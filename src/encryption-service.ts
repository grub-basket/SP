import type { App } from "obsidian";
import { encryptStash, decryptStash, argon2Available } from "./stash-crypto";
import { newId } from "./id-service";
import { KeyfileStore, type VaultKeyfile, type FolderKeyEntry, type KeyfilePasswordSlot } from "./vault-keyfile";
import { OWN_PASSWORD_LABEL, RECOVERY_KEY_LABEL, type StashKeySlot, COPY_STALE_MS, FolderKeystore, KEYFILE_NAME, KEY_CHECK_FAILED, KEY_COPY_NAME, MAKE_RK_UNKNOWN, REWRITE_STALE, wroteNothing, NOT_PASSWORD_ONLY, hasOwnPassword, isCheckedOrOlder, isStepBack, keyLineage, keyRev, laterFile, newerKeyFile, ownPasswordOnly, pickKeyFile, replacedIds, shouldReloadKey, supersedes, type StashKey } from "./folder-keystore";
import { folderKeychainId, folderSecretIdBelongs, isLockableIdOrBackup, vaultTag, generateRecoveryKey, normalizeRecoveryKey, recoveryKeychainId, securePasswordProblem } from "./recovery-key";
import { buildReplacementKey, checkReplaceProof, directlyReplaced, keychainKey6, previousKeysOf, unwrapPreviousKeys, type RingKey } from "./secure-key-replace";
import { checkKeyFile, keySigner, type KeyDoubt, type KeySigner, type OwnKeyChangeKind } from "./key-file-seal";
import { judgeKeyFile, KnownKeyFiles } from "./known-key-files";
import { copiedKeyFile, isOldCopyStaging, replacedOn } from "./secure-old-copy";
import type { KeyBackup, KeyBackups, KeyChange } from "./key-backups";
import { isSecureKeyId, type SecureKey } from "./secure-note-format";

/** Legacy base for a folder key's fallback keychain id (`<base>-f-<keyId>`) — used
 *  for folder entries created before per-key `kcId`s existed. */
const LEGACY_KEYCHAIN_ID = "stashpad-vault-encryption";

/** Why unlockFolder said no, when it wasn't just a wrong password. 0.683.0:
 *  "changed-elsewhere": it opened the folder before, and the password was
 *  changed on another device since; "put-back": it opens only a key file that
 *  isn't believed, and the last confirmed one is back in its place;
 *  "other-key" (0.683.1): it opens the key this folder had before, and the key
 *  file holds a different one (replaced elsewhere, or altered: can't be told). */
export type UnlockRefusal = "invalid-replacement" | "changed-elsewhere" | "put-back" | "other-key";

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

/** 0.639.0 (review round 44): the message for a key-file write that the
 *  caller has confirmed changed nothing. FolderKeystore.writeAtomic's own
 *  words don't fit there ("Don't encrypt this folder…" for a secure folder,
 *  or "the file may hold the new key" after a read-back said it doesn't);
 *  write()'s other refusals already say what happened and are kept. */
function nothingWrittenMessage(e: unknown): string {
  const msg = (e as Error)?.message ?? "error";
  if (/^Couldn't (write|stage) the folder key file/.test(msg)) {
    return "Stashpad couldn't save this folder's key file just now. Nothing was changed; try again.";
  }
  return msg;
}

/** A place a moved folder was followed to: its path when `since` renames had happened. */
interface FollowTarget { path: string; since: number }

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
  /** 0.635.0 (Replace key): for each unlocked session above whose key replaced
   *  older keys, those older keys (opened from its `previousKeys` at unlock),
   *  for READING notes and files still sealed with one. Zeroed and dropped
   *  with the session (dropRing). */
  private folderSessionRings = new Map<string, RingKey[]>();
  /** 0.635.0: key files refused on this device in this run: each said it
   *  replaced a key this device had unlocked, and its proof didn't check with
   *  that key (refuseReplacement). Such a key is never adopted over the
   *  loaded one and never unlocked here. Memory only. */
  private rejectedKeys = new Set<string>();
  /** 0.635.0: told when a key file is refused (above), with its folder. */
  onKeyRejected: ((folder: string) => void) | null = null;
  /** 0.685.1: told when a folder's key was opened or made. */
  onFolderKeyOpened: ((folder: string) => void) | null = null;
  /** 0.721.0: called with the key still there, right before it's dropped (null: every key). */
  onBeforeLock: ((owner: string | null) => void) | null = null;
  /** 0.635.0: told when the index moves a folder to a DIFFERENT key (a
   *  Replace key here or from another device): the plugin locks an open
   *  secure session still holding the old key. */
  onFolderKeyChanged: ((folder: string, fromKeyId: string, toKeyId: string) => void) | null = null;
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
  ) {
    this.keyfiles = new KeyfileStore(app); this.folderKeystore = new FolderKeystore(app);
    this.knownKeys = new KnownKeyFiles({ load: (k) => app.loadLocalStorage(k) as unknown, save: (k, v) => app.saveLocalStorage(k, v) });
  }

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
    this.keepKeychainIds(this.keychainCandidateIds());   // those saved before 0.693.3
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
  /** 0.683.0: this device's record of each folder's confirmed key file. */
  private knownKeys: KnownKeyFiles;
  /** 0.683.0: a change made here was replaced by one made on another device. */
  onKeyChangeLost: ((folder: string, what: OwnKeyChangeKind) => void) | null = null;
  /** 0.683.0: a key file that couldn't be believed. "put-back": the last
   *  confirmed one is in use again; "unsure": nothing to compare it with here. */
  onKeyFileDoubted: ((folder: string, what: KeyDoubt) => void) | null = null;
  /** Key files put back over once in this run: a device that keeps sending the
   *  same one isn't answered each time (two devices would go on for ever). */
  private doubtedFiles = new Set<string>();

  /** Right after a key file was written here. */
  private noteKeyWritten(owner: string, written: StashKey, what: OwnKeyChangeKind | null): void {
    this.knownKeys.wrote(owner, written, keyRev(written), what);
  }

  /** 0.683.5: `file` opened `owner`, where nothing was remembered: is it earlier
   *  than the one remembered for a folder of the same key that's gone (or no
   *  visible files are left, as Obsidian Sync leaves a moved one)? Then `owner` is
   *  that folder moved, with an old key file, or a duplicate of it. They can't be
   *  told apart, so it's only said, and nothing is written. */
  private async olderThanGone(owner: string, file: StashKey): Promise<boolean> {
    for (const [from, known] of this.knownKeys.sameKeyElsewhere(owner, file.keyId)) {
      if (!laterFile(known, file)) continue;
      try { if (from === null || !(await this.app.vault.adapter.exists(from)) || await this.folderKeystore.noVisibleFiles(from)) return true; } catch { /* can't tell */ }
    }
    return false;
  }

  /** 0.683.1: what to hold `file` to: the latest file whose signature checks with
   *  `signer`, among the one confirmed here and the two on disk. When none does,
   *  the unsigned one confirmed here. Checking with the key itself is what ties
   *  a file to it: the key id in a file can be altered. */
  private async keyAnchor(owner: string, file: StashKey, signer: KeySigner): Promise<StashKey | null> {
    const known = this.knownKeys.any(owner);
    const { primary, copy } = await this.folderKeystore.readBoth(owner);
    let best: StashKey | null = null;
    for (const k of [known, primary, copy]) if (k && await checkKeyFile(k, signer) === "ok" && (!best || laterFile(k, best))) best = k;
    return best ?? (known && known.keyId === file.keyId && known.sig === undefined ? known : null);
  }

  /** 0.683.0: hold `file`, a key file of `owner` that `dek` opens, to the last
   *  good one (keyAnchor). When it isn't believed, the good one goes back in its
   *  place and is returned as `good` (use that one). `sure`: it, or `good`, can
   *  be remembered and passed on. `how`:
   *  - "opened": it opened, its older keys checked too;
   *  - "base": the person is opening it or about to change it;
   *  - "refused": as "base", but nothing is confirmed (it was refused already);
   *  - "arrived": while the folder is open. An earlier, genuine file is left to
   *    the step-back rules (reloadFolderKey), and one file is answered once per
   *    run: a device that keeps sending it would go on for ever.
   *  Only "opened" confirms a file without a signature. `dek` stays the caller's. */
  private async putBackIfDoubted(owner: string, file: StashKey, dek: Uint8Array, how: "opened" | "base" | "refused" | "arrived"): Promise<{ good: StashKey | null; sure: boolean }> {
    const signer = await keySigner(dek);
    const verdict = await checkKeyFile(file, signer);
    const anchor = await this.keyAnchor(owner, file, signer);
    const j = judgeKeyFile(file, verdict, anchor);
    const tell = (what: KeyDoubt): void => {
      const id = `${what}\n${JSON.stringify(file)}`;
      if (this.toldDoubted.has(id)) return;
      this.toldDoubted.add(id);
      try { this.onKeyFileDoubted?.(owner, what); } catch { /* the listener's own problem */ }
    };
    if (j === "old" && how === "arrived") return { good: null, sure: true };
    if (anchor && (j === "forged" || j === "old")) {
      const text = JSON.stringify(file);
      if ((how !== "arrived" || !this.doubtedFiles.has(text)) && await this.folderKeystore.putConfirmedBack(owner, anchor, file)) this.doubtedFiles.add(text);
      if (j === "forged") tell("put-back");
      return { good: anchor, sure: true };
    }
    if (j === "warn") { if (how === "opened") tell("unsure"); return { good: null, sure: false }; }
    if (how !== "refused" && (verdict === "ok" || how === "opened")) {
      if (how === "opened" && !this.knownKeys.any(owner) && await this.olderThanGone(owner, file)) tell("older");
      this.confirmKey(owner, file);
      // 0.683.3: its signature checks with the open key: as good as opened.
      if (verdict === "ok") this.folderKeystore.markOpened(file);
    }
    return { good: null, sure: true };
  }
  /** 0.683.2: `good` over `file`, a file that falsely says it replaced good's key
   *  (once per run and file, as "arrived" above). */
  private async putBackOver(owner: string, good: StashKey, file: StashKey): Promise<void> {
    const text = JSON.stringify(file);
    if (!this.doubtedFiles.has(text) && await this.folderKeystore.putConfirmedBack(owner, good, file)) this.doubtedFiles.add(text);
  }

  /** 0.683.2: `folder`'s files hold a key this device has seen replaced, and it
   *  remembers the key file that replaced it: that one goes back. True when it did. */
  async bringBackReplacingKey(folder: string): Promise<boolean> {
    const owner = this.owningFolder(folder), disk = owner ? this.folderKeyFiles.get(owner) : null;
    if (!owner || !disk || !this.retiredKeyIds().has(disk.keyId)) return false;
    const good = this.knownKeys.any(owner);
    if (!good || !supersedes(good, disk) || this.retiredKeyIds().has(good.keyId) || this.rejectedKeys.has(good.keyId)) return false;
    if (!(await this.folderKeystore.putConfirmedBack(owner, good, disk)) || this.unloaded || this.folderKeyFiles.get(owner) !== disk) return false;
    console.warn(`[Stashpad] the files of ${owner} held a key that was replaced; put the new key's file back.`);
    this.indexEpoch++;
    this.rememberKeyFolder(owner, good);
    return true;
  }

  /** 0.683.2: the lock each folder that's open with an unconfirmed key file was
   *  opened with (its `wrapped` text), and whether that was a recovery key. */
  private unsureLocks = new Map<string, { wrapped: string; generated: boolean }>();

  /** 0.683.2: a change is about to be built on `disk`, whose signature is wrong,
   *  with nothing to hold it to. Signing it would vouch for every lock in it, so
   *  only the one this folder was opened with stays, and the file is signed. */
  private async keepOpenedLock(owner: string, disk: StashKey, dek: Uint8Array): Promise<StashKey> {
    const lock = this.unsureLocks.get(owner), slot = lock && disk.slots.find((s) => s?.wrapped === lock.wrapped);
    if (!lock || !slot) throw new Error("This folder's key file doesn't match its signature. Lock the folder, unlock it again, then try again. Nothing was changed.");
    const only = { ...slot, label: lock.generated ? "Recovery key" : "Folder password" };
    delete only.recovery; delete only.recoveryKey;
    const written = await this.folderKeystore.write(owner, { ...disk, slots: [only], rev: 0, line: [] }, await keySigner(dek));
    if (lock.generated) this.noteGeneratedSeen(disk.keyId); else this.notePasswordSeen(disk.keyId);
    this.noteKeyWritten(owner, written, null);
    this.indexEpoch++;
    this.rememberKeyFolder(owner, written);
    this.unsureLocks.delete(owner);
    return written;
  }

  /** 0.683.6: Obsidian reported a folder deleted (KnownKeyFiles.deleted). */
  folderDeleted(path: string): void {
    const f = this.cleanFolder(path);
    if (!f) return;
    this.knownKeys.deleted(f);
    this.indexEpoch++;                                 // 0.683.7: a walk that read the deleted files publishes nothing
    for (const [k, sk] of this.folderKeyFiles) if (k === f || k.startsWith(`${f}/`)) this.deletedEntries.set(k, sk);
  }
  /** 0.683.6: index entries of folders reported deleted since they were loaded.
   *  Such an entry never goes over a file that's there now. Matched by object:
   *  one loaded since isn't it. */
  private deletedEntries = new Map<string, StashKey>();
  /** The index entry for `folder`, unless it's a deleted folder's. */
  private loadedHere(folder: string): StashKey | undefined {
    const k = this.folderKeyFiles.get(folder);
    return k && this.deletedEntries.get(folder) === k ? undefined : k;
  }

  private confirmKey(owner: string, file: StashKey): void {
    for (const what of this.knownKeys.confirm(owner, file, keyRev(file))) { try { this.onKeyChangeLost?.(owner, what); } catch { /* the listener's own problem */ } }
  }
  private toldDoubted = new Set<string>();

  /** 0.683.1: the folder is open with a key file that was never confirmed (its
   *  signature is wrong), and a good one is here now: that one is loaded, and
   *  goes over the other, whatever their numbers. True when it was. */
  private async settleUnsure(f: string, loaded: StashKey): Promise<boolean> {
    const dek = this.folderSessionKeyIds.get(f) === loaded.keyId ? this.folderSessionKeys.get(f)?.slice() : null;
    if (!dek) return false;
    try {
      const signer = await keySigner(dek);
      if (await checkKeyFile(loaded, signer) === "ok") return false;   // 0.683.3: an unsigned one too
      const good = await this.keyAnchor(f, loaded, signer);
      if (!good || good.sig === undefined || this.unloaded || this.folderKeyFiles.get(f) !== loaded) return false;
      await this.folderKeystore.putConfirmedBack(f, good, loaded);
      this.indexEpoch++;
      this.rememberKeyFolder(f, good);
      if (this.folderSessionKeyIds.get(f) === loaded.keyId) this.folderSessionKeyIds.set(f, good.keyId);
      this.confirmKey(f, good);
      return true;
    } finally { dek.fill(0); }
  }

  private rememberKeyFolder(folder: string, sk: StashKey): void {
    const f = this.cleanFolder(folder);
    // 0.633.0 (blind review round 3): every single-folder update invalidates a
    // walk in flight, as setupFolderKey and reloadFolderKey already did by hand.
    // A password or recovery change didn't: a walk that had read the older file
    // still published it (its copy readable, so not a "step back" to keep), and
    // the index went back to the old slots until the next reload. The walk now
    // publishes nothing and the next caller walks again (a cost, not a risk).
    this.indexEpoch++;
    const prev = this.folderKeyFiles.get(f);
    this.folderKeyFiles.set(f, sk);
    if (!this.registry().has(f)) { this.registry().add(f); this.schedulePersist(); }
    if (prev && prev.keyId !== sk.keyId) this.tellKeyChanged(f, prev.keyId, sk.keyId);
  }

  /** 0.635.0: the whole-index publish (the walk, the registry fast path):
   *  replace the index and tell onFolderKeyChanged about each folder whose
   *  key id changed. */
  private publishIndex(next: Map<string, StashKey>): void {
    const before = this.folderKeyFiles;
    this.folderKeyFiles = next;
    for (const [f, sk] of next) {
      const prev = before.get(f);
      if (prev && prev.keyId !== sk.keyId) this.tellKeyChanged(f, prev.keyId, sk.keyId);
    }
  }
  private tellKeyChanged(f: string, from: string, to: string): void {
    try { this.onFolderKeyChanged?.(f, from, to); } catch { /* the listener's own problem */ }
  }

  /** 0.635.0: zero and drop `owner`'s ring of older keys. */
  private dropRing(owner: string): void {
    for (const k of this.folderSessionRings.get(owner) ?? []) k.dek.fill(0);
    this.folderSessionRings.delete(owner);
  }

  /** 0.635.0: may the index move `f` from the loaded key to `disk`, a
   *  different key file? Refused (true) when `disk` was refused here before,
   *  or when this device has the loaded key unlocked and can't confirm `disk`
   *  was made with it (secure-key-replace.ts checkReplaceProof): then it may
   *  be planted (write access to the synced files is enough to put one
   *  there), and adopting it would lock the folder and ask for a password its
   *  maker chose. For a secure folder's key (review round 1) "confirm" means
   *  `disk` replaces the loaded key DIRECTLY with a proof that checks; any
   *  other different key is refused while the loaded key is held here. For
   *  an ordinary folder only a file naming the loaded key last is checked.
   *  Allowed (false): a step back (0.633.0's rules decide), or the loaded key
   *  isn't unlocked here (nothing to check with; tryAutoUnlockFolder's
   *  keychain rules cover that case). */
  private async refuseReplacement(f: string, loaded: StashKey, disk: StashKey): Promise<boolean> {
    if (disk.keyId === loaded.keyId) {
      // 0.683.0: another file of the same key: made with the folder's key?
      if (JSON.stringify(disk) === JSON.stringify(loaded)) return false;
      const open = this.folderSessionKeyIds.get(f) === loaded.keyId ? this.folderSessionKeys.get(f)?.slice() : null;
      if (!open) return false;                           // not unlocked here: checked when it opens
      try { return (await this.putBackIfDoubted(f, disk, open, "arrived")).good !== null; } finally { open.fill(0); }
    }
    if (this.rejectedKeys.has(disk.keyId)) return true;
    // A step back (an older revision, or a key the loaded one replaced) is the
    // 0.633.0 rules' business, not this check's.
    if (isStepBack(loaded, disk)) return false;
    const dek = this.folderSessionKeys.get(f);
    if (!dek || this.folderSessionKeyIds.get(f) !== loaded.keyId) return false;   // not unlocked here: can't check
    // Blind review round 1: checking only a file that names the loaded key
    // LAST let a planted file skip the check by adding any id after it
    // (`replaces: [loaded, "zz"]`), and an unrelated file (one that doesn't
    // name the loaded key at all) was adopted on a device holding only the
    // visible copy. For a SECURE folder's key held open here, any other key
    // file must replace the loaded key directly and prove it. The cost: a
    // device that stayed open through two real replacements elsewhere can't
    // follow them until it restarts (the warning says so).
    const strict = this.secureMarkNames(f, loaded);
    // 0.683.2: an ordinary folder's key is never replaced, so there too a file
    // that says it replaced the loaded one must prove it.
    if (!strict && !supersedes(disk, loaded)) return false;
    let verdict: "ok" | "bad" | "none" = "bad";
    if (supersedes(disk, loaded) && directlyReplaced(disk) === loaded.keyId) {
      const copy = dek.slice();
      try { verdict = await checkReplaceProof(disk, copy); } finally { copy.fill(0); }
    }
    if (verdict === "ok") return false;
    if (!strict && this.folderKeystore.wasOpened(loaded)) await this.putBackOver(f, loaded, disk);
    this.rejectedKeys.add(disk.keyId);
    console.warn(`[Stashpad] a key file in ${f} couldn't be confirmed as made with the folder's key; kept the current key.`);
    try { this.onKeyRejected?.(f); } catch { /* the listener's own problem */ }
    return true;
  }

  /** 0.633.0: a whole-index result (the walk, the registry fast path) replaces
   *  the index, except where it read a step BACK from the key already loaded for
   *  a folder (isStepBack: a key the loaded one replaced, or an older revision
   *  of it). Since 0.648.14 those folders keep their loaded key in the result
   *  and are listed in `recheck`; the caller runs reloadFolderKey for each once
   *  the result is published (recheckStepsBack), which reads the files again
   *  and applies the rules: the step back is ignored while the visible copy
   *  looks mid-sync, the loaded key goes back as the copy where it may, and
   *  otherwise the disk's truth is taken (0.633.0 review round 2: keeping the
   *  loaded key there kept a key no file holds). Folders the result doesn't
   *  have are still dropped: absence is the walk's call. Async
   *  (refuseReplacement), so callers re-check their epoch after it. */
  private async withoutStepsBack(found: Map<string, StashKey>, recheck: string[]): Promise<Map<string, StashKey>> {
    for (const [f, sk] of found) {
      const loaded = this.folderKeyFiles.get(f);
      if (!loaded) continue;
      // 0.635.0: nor to a replacing key this device refuses (refuseReplacement).
      if (await this.refuseReplacement(f, loaded, sk)) { found.set(f, loaded); continue; }
      if (!isStepBack(loaded, sk)) continue;
      // Live test of 0.648.14: no step back is taken here (before, one with the
      // copy not mid-sync was, a retired key included). The walk read the
      // files before now and can't put a newer key back; reloadFolderKey (run
      // for these folders once the result is published, recheckStepsBack)
      // reads them again and either puts the loaded key back as the copy or
      // takes the step back by the 0.633.0 rules. Before, a walk that read an
      // older copy published it, and the device stepped back for good while
      // the copy was put back to the newer key.
      found.set(f, loaded);
      recheck.push(f);
    }
    return found;
  }

  /** Live test of 0.648.14: the folders a whole-index result stepped back
   *  from (withoutStepsBack), each reloaded once that result is published. */
  private async recheckStepsBack(folders: string[]): Promise<void> {
    for (const f of folders) {
      if (this.unloaded) return;
      try { await this.reloadFolderKey(f); } catch { /* the next reload tries again */ }
    }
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
    // Confirming round 5 (h), 0.648.20: Obsidian fires this event for the
    // folder and then for every folder inside it, and the folder's own call
    // has already moved everything under it: such a call changes nothing.
    // 0.669.2: nor one whose old outer folder sync made again in between.
    const last = this.lastFolderRename, t = Date.now();
    if (last && t - last.at < 10_000 && from.startsWith(`${last.from}/`) && to === last.to + from.slice(last.from.length)) return;
    if (this.isInnerRenameEvent(from)) return;
    this.lastFolderRename = { from, to, at: t };
    this.followMovedOn(from, to, true);
    this.knownKeys.move(from, to);
    // 0.633.0 (blind review round 4): a walk in flight read the key under the
    // OLD path; publishing it would put the key back under a name that no
    // longer exists and drop it from the new one. Invalidate it, like every
    // single-folder index update (rememberKeyFolder).
    this.indexEpoch++;
    const re = (p: string): string | null => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : null);
    // Confirming round 3 (h), 0.648.18: what these hold under the new name
    // belonged to a folder there before (deleted: a folder can't be renamed
    // onto one that exists), and nothing removes it on delete: the index
    // keeps it until the next walk. Skipping the move when the new name was
    // taken left the renamed folder's key under its old name and the deleted
    // folder's key at the new one, so the renamed folder was judged by a key
    // that isn't in it. So the renamed folder's entries replace everything
    // under the new name: the unlocked sessions and the probe cache there
    // always (never filled from the disk, so a deleted folder's: its keys
    // are zeroed, never bytes the renamed folder holds too); the index when
    // it holds keys of the renamed folder. When it holds none, what it has
    // under the new name may be a deleted folder's or (a walk ran since the
    // rename) the renamed folder's own: the disk tells them apart
    // (dropStaleUnder; round 4, 0.648.19).
    const underTo = (p: string): boolean => p === to || p.startsWith(`${to}/`);
    const keep = new Set<Uint8Array>();
    for (const [k, v] of this.folderSessionKeys) if (re(k) !== null) keep.add(v);
    for (const [k, ring] of this.folderSessionRings) if (re(k) !== null) for (const r of ring) keep.add(r.dek);
    let indexMoved = false;
    for (const m of [this.folderSessionKeys, this.folderSessionKeyIds, this.folderSessionRings, this.folderKeyFiles, this.negativeProbes] as Map<string, unknown>[]) {
      const moves: [string, unknown][] = [];
      for (const [k, v] of m) { const n = re(k); if (n !== null) moves.push([n, v]); }
      if (m === (this.folderKeyFiles as Map<string, unknown>)) {
        indexMoved = moves.length > 0;
        if (!indexMoved) continue;
      }
      for (const k of [...m.keys()]) {
        if (re(k) === null && !underTo(k)) continue;
        if (re(k) === null) this.zeroSession(m, k, keep);
        m.delete(k);
      }
      for (const [n, v] of moves) m.set(n, v);
    }
    if (!indexMoved && [...this.folderKeyFiles.keys()].some(underTo)) {
      this.renameCheck = Promise.all([this.renameCheck, this.dropStaleUnder(to)]).then(() => undefined);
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

  private lastFolderRename: { from: string; to: string; at: number } | null = null;
  /** Round 4 (h), 0.648.19: the checks renameFolderPath started (tests
   *  await them). */
  renameCheck: Promise<void> | null = null;

  /** Zero the key bytes `m` holds at `k` (a session key, or a ring's keys),
   *  unless they're in `keep`. Other maps hold no bytes. */
  private zeroSession(m: Map<string, unknown>, k: string, keep: ReadonlySet<Uint8Array>): void {
    if (m === (this.folderSessionKeys as Map<string, unknown>)) {
      const v = this.folderSessionKeys.get(k);
      if (v && !keep.has(v)) v.fill(0);
    } else if (m === (this.folderSessionRings as Map<string, unknown>)) {
      for (const r of this.folderSessionRings.get(k) ?? []) if (!keep.has(r.dek)) r.dek.fill(0);
    }
  }

  /** Confirming round 5 (h), 0.648.20: is this the rename event Obsidian
   *  fires for a folder INSIDE one just renamed? Its adapter renames the
   *  folder on disk, takes the folder out of the vault's tree under its old
   *  path and fires its event, and only then fires one for each path inside
   *  it (after an await, on desktop). So for such an event some folder above
   *  `from` is missing from the tree, while a real rename of a folder leaves
   *  every folder above it in place. Every folder above is checked, not just
   *  the parent: the inner events don't come in a fixed depth order. */
  private isInnerRenameEvent(from: string): boolean {
    const vault = this.app?.vault;
    if (typeof vault?.getAbstractFileByPath !== "function") return false;
    for (let i = from.lastIndexOf("/"); i > 0; i = from.lastIndexOf("/", i - 1)) {
      if (!vault.getAbstractFileByPath(from.slice(0, i))) return true;
    }
    return false;
  }

  /** Round 4 (h), 0.648.19; round 5, 0.648.20: after a folder with no key of
   *  its own in the index was renamed onto `to`, drop the index entries at
   *  `to` and below that the disk shows aren't keys there. A deleted folder's
   *  key (the index keeps it until the next walk) would otherwise be taken
   *  as the renamed folder's, unlocked from the keychain and used to seal its
   *  notes, though its file went to the trash. Dropped: an entry where no
   *  folder is (the vault's tree), and one whose folder's key file names a key
   *  unrelated to it by any Replace key, or whose folder's listing shows no
   *  key file. Left (the walk a rename brings decides): a key file there that
   *  doesn't read, a listing that fails (only a successful one tells that a
   *  key file is absent: Obsidian's `exists` answers false on any error), and
   *  an entry the index changed meanwhile. */
  private dropStaleUnder(to: string): Promise<void> {
    return this.dropStale([...this.folderKeyFiles.keys()].filter((p) => p === to || p.startsWith(`${to}/`)), false);
  }
  /** 0.662.2: the same for `folder` alone, its open session too. */
  private dropStaleAt(folder: string): Promise<void> { return this.dropStale([folder], true); }
  private async dropStale(folders: string[], sessionsToo: boolean): Promise<void> {
    const related = (a: StashKey, b: StashKey): boolean => keyLineage(a).includes(b.keyId) || keyLineage(b).includes(a.keyId);
    for (const k of folders) {
      const indexed = this.folderKeyFiles.get(k);
      if (!indexed) continue;
      const node = this.app?.vault?.getAbstractFileByPath?.(k) as { children?: unknown } | null | undefined;
      let stale: boolean;
      if (!node || !Array.isArray(node.children)) stale = true;
      else {
        const disk = (await this.folderKeystore.readWithSource(k).catch(() => null))?.sk ?? null;
        if (disk) stale = !related(indexed, disk);
        else {
          let files: string[];
          try { files = (await this.app.vault.adapter.list(k)).files; } catch { continue; }
          const names = files.map((f) => f.slice(f.lastIndexOf("/") + 1));
          if (names.includes(KEYFILE_NAME) || names.includes(KEY_COPY_NAME)) continue;
          stale = true;
        }
      }
      if (this.unloaded) return;
      if (this.folderKeyFiles.get(k) !== indexed) continue;
      if (!stale) continue;
      this.folderKeyFiles.delete(k);
      if (!sessionsToo) continue;
      this.indexEpoch++;                                // a walk that read the old file publishes nothing
      const keep = new Set<Uint8Array>();                // bytes another open folder shares
      for (const [p, v] of this.folderSessionKeys) if (p !== k) keep.add(v);
      for (const [p, ring] of this.folderSessionRings) if (p !== k) for (const r of ring) keep.add(r.dek);
      for (const m of [this.folderSessionKeys, this.folderSessionKeyIds, this.folderSessionRings] as Map<string, unknown>[]) {
        this.zeroSession(m, k, keep);
        m.delete(k);
      }
    }
  }

  /** 0.662.0: a folder appeared at `path`. The index (and an unlocked session)
   *  can still hold the key of a folder DELETED there, until the next walk: the
   *  new one was taken as keyed by it, and a note locked in it was sealed with
   *  a key whose file is in the trash. What the disk doesn't bear out goes. A
   *  folder that came back (Undo) has its key file, so it keeps both. */
  folderCreated(path: string): Promise<void> {
    const f = this.cleanFolder(path);
    // 0.662.2: this folder only. One inside it fires its own event, and isn't in
    // Obsidian's tree yet at this one: a keyed subfolder that came back whole
    // lost its key until the next walk.
    if (f) this.followAgain(f);
    if (!f || !this.folderKeyFiles.has(f)) return Promise.resolve();
    // 0.683.6: what's left is for a key file that's there: that one counts.
    return this.dropStaleAt(f).then(() => this.folderKeyFiles.has(f) && !this.loadedHere(f) ? this.reloadFolderKey(f) : undefined);
  }

  /** 0.675.0: a folder's visible key copy came in or changed. For a folder the
   *  index doesn't know (a deleted one that sync puts back file by file: the
   *  folder first, which dropped its key here), the key is loaded now, not at the
   *  next walk. Its session was wiped then: it opens with its password again. */
  async keyCopyArrived(folder: string): Promise<void> {
    const f = this.cleanFolder(folder);
    if (!f) return;
    this.followAgain(f);
    if (this.folderKeyFiles.has(f)) return this.reloadFolderKey(f);
    await this.whenKeysReady();
    for (let again = 3; again > 0 && !this.unloaded && !this.folderKeyFiles.has(f); again--) {
      const epoch = this.indexEpoch;
      const sk = await this.readNotRefused(f);
      if (!sk || this.unloaded) return;
      if (epoch !== this.indexEpoch) continue;          // the index changed (a rename, say): look again
      this.rememberKeyFolder(f, sk);
      this.negativeProbes.clear();
    }
  }

  /** 0.676.0: a folder's key file for a place the index doesn't know: never one
   *  this device refused (rejectedKeys) while the other file holds another key. */
  private async readNotRefused(f: string): Promise<StashKey | null> {
    const sk = await this.folderKeystore.read(f);
    if (!sk || !this.rejectedKeys.has(sk.keyId)) return sk;
    for (const other of [await this.folderKeystore.readPrimary(f), await this.folderKeystore.readCopy(f)]) {
      if (other && !this.rejectedKeys.has(other.keyId)) return other;
    }
    return null;
  }
  /** 0.676.2: the same for the index and the search up a path, but a folder whose
   *  only key was refused still counts as keyed (it shows as locked, as before). */
  private async readPreferred(f: string): Promise<StashKey | null> {
    return await this.readNotRefused(f) ?? await this.folderKeystore.read(f);
  }

  /** 0.675.0: folders followed to a new place in this session. A keyed folder
   *  inside one can arrive later than it, or the old place be emptied later:
   *  its key is tried again when something comes in there, and a few times after.
   *  What the person did there since holds for every later try and follow
   *  (0.676.0): `locked` places don't open again, `gone` ones (their encryption
   *  was removed) don't get a key back. `reached`: places that had a key once.
   *  Their session is never handed over again, and a late try leaves one without
   *  a key now alone (0.676.1: deleted, renamed, or another folder of that name).
   *  Kept past the hour the tries last.
   *  `targets`: the places followed to, the present one last (0.676.3: the
   *  earlier ones too, so going back to one finds its folders). Each is a path as
   *  it was when `renames` had `since` entries; `to` is the last one's path now. */
  private followed: { from: string; to: string; targets: FollowTarget[]; at: number; gone: Set<string>; locked: Set<string>; reached: Set<string> }[] = [];
  /** Every folder rename of this session, in order (and follows, which move on
   *  what was followed before). A folder is looked for under the name it has now,
   *  wherever it went, never at an old one, where another folder may be. */
  private renames: [string, string][] = [];
  private pathNow(p: string, since: number): string {
    for (let i = since; i < this.renames.length; i++) p = this.movedPath(p, ...this.renames[i]);
    return p;
  }
  /** Where the folder `k` of the old place `from` is now. */
  private destOf(t: FollowTarget, from: string, k: string): string { return this.pathNow(t.path + k.slice(from.length), t.since); }
  /** The target for following to `to`: an earlier one that is there now, or new. */
  private targetAt(targets: FollowTarget[], to: string): FollowTarget {
    return targets.find((t) => this.pathNow(t.path, t.since) === to) ?? { path: to, since: this.renames.length };
  }
  private movedPath(p: string, from: string, to: string): string {
    return p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p;
  }
  private followTimer: number | null = null;
  private static readonly FOLLOW_AGAIN_MS = [10_000, 30_000, 120_000, 600_000];
  private static readonly FOLLOW_FOR_MS = 60 * 60_000;
  private keyedUnder(from: string): string[] { return [...this.folderKeyFiles.keys()].filter((k) => k === from || k.startsWith(`${from}/`)); }
  /** Something came in at `path`: try again from the first wait. */
  private followAgain(path: string): void {
    if (this.followed.some((m) => path === m.to || path.startsWith(`${m.to}/`))) this.scheduleFollow(0);
  }
  private scheduleFollow(step: number): void {
    this.followed = this.followed.filter((m) => this.keyedUnder(m.from).length > 0);
    if (this.followTimer !== null) window.clearTimeout(this.followTimer);
    this.followTimer = null;
    const wait = EncryptionService.FOLLOW_AGAIN_MS[step];
    if (this.unloaded || !this.followed.some((m) => this.stillFollowing(m)) || wait === undefined) return;
    this.followTimer = window.setTimeout(() => {
      this.followTimer = null;
      void this.followLate().then(() => { if (this.followTimer === null) this.scheduleFollow(step + 1); });
    }, wait);
  }
  private stillFollowing(m: { at: number }): boolean { return m.at > Date.now() - EncryptionService.FOLLOW_FOR_MS; }
  /** One more try for every key still in an old place. Never throws. */
  private async followLate(): Promise<void> {
    for (const m of [...this.followed]) if (this.stillFollowing(m)) await this.followKeysOf(m, this.keyedUnder(m.from), true);
    this.negativeProbes.clear();
  }
  /** Each of `keys` (folders under `m.from`) to its place under `m.to`.
   *  0.675.1 (blind review): what happened there since is the person's: a folder
   *  they locked must not open again, nor one get its key back after its
   *  encryption was removed. */
  private async followKeysOf(m: (typeof this.followed)[number], keys: Iterable<string>, late = false): Promise<void> {
    const from = m.from;                                // as it was for `keys`
    for (const k of keys) {
      if (this.unloaded) return;
      const dest = (): string => this.destOf(m.targets[m.targets.length - 1], from, k);   // asked again: `m` can be moved on meanwhile
      if (m.gone.has(dest()) || (late && m.reached.has(dest()) && !this.folderKeyFiles.has(dest()))) continue;
      const before = m.reached.has(dest());
      try { await this.followMovedKey(k, dest(), () => before || m.gone.has(dest()) || [...m.locked].some((l) => dest() === l || dest().startsWith(`${l}/`))); }
      catch { /* the next try */ }
      if (this.folderKeyFiles.has(dest())) m.reached.add(dest());
    }
  }
  /** 0.676.0: a followed folder went on to another place (A to B, then B to C),
   *  or was renamed (`renamed`), as may a folder in or above it: what is still
   *  in A belongs in C now. A real rename can move the old place along too. */
  private followMovedOn(from: string, to: string, renamed = false): void {
    this.renames.push([from, to]);
    for (const m of this.followed) {
      const t = m.targets[m.targets.length - 1], at = this.pathNow(t.path, t.since);
      if (at !== m.to) m.at = Date.now();
      m.to = at;
      if (renamed) m.from = this.movedPath(m.from, from, to);
      // Under both names: a new folder of the old name isn't the one followed.
      for (const s of [m.gone, m.locked, m.reached]) for (const p of [...s]) s.add(this.movedPath(p, from, to));
    }
    this.followed = this.followed.filter((m) => m.from !== m.to);
  }

  /** 0.675.0: would following `oldPath` to `newPath` move a key into a place
   *  that has none of its own? The person is asked before that (a folder picked
   *  by hand can be the wrong one). */
  async followMovesKey(oldPath: string, newPath: string): Promise<boolean> {
    const from = this.cleanFolder(oldPath), to = this.cleanFolder(newPath);
    if (!from || !to || from === to) return false;
    const m = this.followed.find((x) => x.from === from);
    const target = this.targetAt(m?.targets ?? [], to);   // the one followMovedFolder will use
    for (const k of new Set([from, ...this.keyedUnder(from)])) {
      const at = this.destOf(target, from, k);
      if (m?.gone.has(at)) continue;                    // 0.676.1: followMovedFolder won't
      if (await this.folderKeystore.readPrimary(k) && !(await this.folderKeystore.read(at))) return true;
    }
    return false;
  }

  /** 0.662.0: a folder moved on another device and this one now follows it
   *  from `oldPath` to `newPath`. Sync leaves the hidden `.stashkey` behind in
   *  the old place (a shell), so the new folder could be without its key while
   *  its secure marker moved. The file follows when it isn't there yet, then
   *  the session and the index do (renameFolderPath). Never throws. */
  async followMovedFolder(oldPath: string, newPath: string): Promise<void> {
    const from = this.cleanFolder(oldPath), to = this.cleanFolder(newPath);
    if (!from || !to || from === to) return;
    try {
      // 0.662.2: each keyed folder on its own, never renameFolderPath: that is
      // for a folder renamed onto a free name, and this one was there already,
      // maybe unlocked, maybe with another key in a subfolder.
      const keyed = new Set([from, ...this.keyedUnder(from)]);
      this.followMovedOn(from, to);
      // 0.676.0: followed there before: what was locked or removed since stays so.
      // 0.676.2: also when it was followed to another place in between.
      const same = this.followed.filter((x) => x.from === from);
      const all = (of: "gone" | "locked" | "reached"): Set<string> => new Set(same.flatMap((x) => [...x[of]]));
      const targets = same.flatMap((x) => x.targets), target = this.targetAt(targets, to);
      // The same record goes on, so a try under way sees the new place and what is locked.
      const m = same[0] ?? { from, to, targets: [], at: 0, gone: new Set<string>(), locked: new Set<string>(), reached: new Set<string>() };
      if (same.length > 1) { m.gone = all("gone"); m.locked = all("locked"); m.reached = all("reached"); }
      m.targets = [...targets.filter((t) => t !== target), target];
      m.to = to;
      m.at = Date.now();
      this.followed = [...this.followed.filter((x) => x.from !== from), m];
      await this.followKeysOf(m, keyed);
      this.negativeProbes.clear();
      this.scheduleFollow(0);
    } catch (e) { console.warn("[Stashpad] a moved folder's key couldn't follow it", (e as Error)?.message); }
  }

  /** One keyed folder of followMovedFolder. What the new place has (its key,
   *  an open session) always wins; the session goes along only to the same key,
   *  and not when `stay` says the place was locked meanwhile. */
  private async followMovedKey(from: string, to: string, stay: () => boolean = () => false): Promise<void> {
    await this.folderKeystore.moveLeftBehindKey(from, to);
    const there = await this.readNotRefused(to);
    if (this.unloaded) return;
    const indexed = this.folderKeyFiles.get(from);
    // 0.675.0: also over an older one, loaded from a copy sync brought before
    // the key left behind came along: the folder showed as locked until a reload.
    // 0.675.1 (blind review): by reloadFolderKey, whose rules refuse a key file
    // this device can't confirm (a planted one would lock the folder).
    if (there && !this.folderKeyFiles.has(to)) this.rememberKeyFolder(to, there);
    else if (there) await this.reloadFolderKey(to);
    if (this.unloaded) return;
    if (!indexed || !there || !(keyLineage(there).includes(indexed.keyId) || keyLineage(indexed).includes(there.keyId))) return;
    const dek = this.folderSessionKeys.get(from);
    const opened = this.folderSessionKeyIds.get(from);
    if (dek && opened === there.keyId && opened === this.folderKeyFiles.get(to)?.keyId && !this.folderSessionKeys.has(to) && !stay()) {
      this.folderSessionKeys.set(to, dek.slice());
      this.folderSessionKeyIds.set(to, opened);
      const ring = this.folderSessionRings.get(from);
      if (ring) this.folderSessionRings.set(to, ring.map((r) => ({ ...r, dek: r.dek.slice() })));
    }
    await this.dropStaleAt(from);                       // the old place, unless its key file is still there
  }

  /** 0.648.0 (review round 1): a folder whose key file went to the trash with
   *  it (a brand-new secure folder removed because its key was never saved):
   *  its session key is zeroed and it leaves the index and the registry. */
  forgetRemovedFolderKey(folder: string): void {
    this.lockFolder(folder);
    // Fix review: as removeFolderKeyFile does, so a walk already under way
    // can't publish this folder's key back into the index.
    this.indexEpoch++;
    this.forgetKeyFolder(folder);
  }

  /** Continuous review, fix review 2 of 0.648.8: a brand-new secure folder
   *  whose key write failed was taken back. As forgetRemovedFolderKey, but
   *  locks only a key the folder holds itself: nothing registered it, and
   *  lockFolder on a folder with no key of its own would lock the folder
   *  that owns one (a parent's open session). The epoch bump stops a walk
   *  already under way from publishing the key file it may have read. */
  forgetFailedNewFolderKey(folder: string): void {
    if (this.hasOwnFolderKey(folder)) this.lockFolder(folder);
    this.indexEpoch++;
    this.forgetKeyFolder(folder);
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
    this.followed = [];                                // 0.675.1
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
    let waiting = false;
    for (const folder of [...this.folderKeyFiles.keys()]) {
      if (this.unloaded) break;
      // 0.648.10: with the loaded key, so an older `.stashkey` never becomes the copy.
      const r = await this.folderKeystore.ensureCopy(folder, { loaded: this.loadedHere(folder), retired: this.retiredKeyIds() });
      if (r === "created") created++;
      else if (r === "repaired" || r === "upgraded") repaired++;   // 0.633.0: upgraded = a replaced key's copy brought forward
      else if (r === "waiting") waiting = true;
    }
    // Confirming round (g): a copy that couldn't be read is only judged by
    // this device's own clock (ensureCopy), so this run can't repair it: look
    // again once that wait is over (once; it schedules another if needed).
    if (waiting) this.scheduleCopyRecheck();
    return { created, repaired };
  }
  private scheduleCopyRecheck(): void {
    if (this.unloaded || this.copyRecheckTimer !== null) return;
    this.copyRecheckTimer = window.setTimeout(() => {
      this.copyRecheckTimer = null;
      if (!this.unloaded) void this.backfillKeyCopies().catch(() => { /* next start */ });
    }, COPY_STALE_MS + 60_000);
  }
  private copyRecheckTimer: number | null = null;

  /** 0.615.0: the key file a change should be built on, read fresh from disk. The
   *  in-memory copy can be stale once a newer visible copy has arrived by sync,
   *  and building on it would quietly undo the other device's change. Refuses if
   *  the disk now holds a DIFFERENT key than the one unlocked in this session:
   *  re-wrapping this session's DEK into that file would corrupt it. */
  private async freshKeyFor(owner: string, change: KeyChange): Promise<StashKey | null> {
    const { file, backedUp } = await this.freshKeyFile(owner, change === "key");
    if (file && !backedUp) await this.backUpKey(owner, file, change);
    return file;
  }

  /** 0.684.0: where key files are backed up before a change. */
  keyBackups: KeyBackups | null = null;
  /** The setting: save one before each change? (Saved ones can be used either way.) */
  backUpKeys: () => boolean = () => true;
  /** A backup couldn't be saved: what to do. Unset: nothing is changed. */
  onBackupFailed: ((folder: string, why: string) => Promise<"again" | "without" | "stop">) | null = null;

  /** 0.684.0 (RL-7): nothing is changed until the key file as it is now is saved
   *  and read back, unless the person goes ahead without. Every change of a key
   *  file passes here (freshKeyFor), before it has written anything. */
  private async backUpKey(owner: string, file: StashKey, change: KeyChange): Promise<void> {
    for (;;) {
      const to = this.keyBackups;
      if (!to || !this.backUpKeys()) return;
      try { return await to.save(owner, file, change); }
      catch (e) {
        console.warn("[Stashpad] couldn't back up a folder's key file", e);
        const open = !!this.sessionKey(owner);
        const what = await (this.onBackupFailed?.(owner, (e as Error)?.message || "unknown error") ?? Promise.resolve("stop" as const));
        // 0.684.2: the question can wait for hours; a lock meanwhile (idle, or by
        // hand) takes the folder's key away, so the change it was for goes too.
        if (open && !this.sessionKey(owner)) throw new Error("This folder was locked while the question was open. Nothing was changed.");
        if (what === "without") return;
        if (what === "stop") throw new Error("The folder's key file couldn't be backed up first. Nothing was changed.");
      }
    }
  }

  /** The folder whose key `folder` uses, also when its key file is gone and no
   *  key scan finds it any more: this device remembers the last one it opened. */
  private keyOwner(folder: string): string | null {
    const f = this.cleanFolder(folder);
    return this.keyFileMissing(f) ? f : this.owningFolder(f);
  }
  /** 0.684.1: `folder` had a key file of its own that isn't there any more (a
   *  parent may have one). Goes by the last key scan; keyFileGone asks the disk. */
  keyFileMissing(folder: string): boolean {
    const f = this.cleanFolder(folder);
    return !this.hasOwnFolderKey(f) && !!this.knownKeys.any(f);
  }
  /** 0.685.1: keyFileMissing for `folder` or a folder it's in. */
  hasMissingKey(folder: string): boolean { return this.withParents(folder).some((p) => this.keyFileMissing(p)); }
  /** `folder` and every folder it's in, nearest first, the vault root ("") last. */
  private withParents(folder: string): string[] {
    const out: string[] = [];
    for (let p = this.cleanFolder(folder); p; p = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") out.push(p);
    return [...out, ""];
  }
  /** 0.684.3: `folder`, or the nearest parent, whose key file is missing. Only
   *  folders that exist (0.684.4): one that's gone has nothing locked in it. */
  async missingKeyOwner(folder: string): Promise<string | null> {
    for (const p of this.withParents(folder)) {
      if (this.hasOwnFolderKey(p)) return null;
      if (this.keyFileMissing(p) && !(await this.folderKeystore.hasFile(p)) && await this.app.vault.adapter.exists(p || "/")) return p;
    }
    return null;
  }
  /** 0.685.5: the id of the key whose file is missing. */
  missingKeyId(folder: string): string | null {
    const f = this.cleanFolder(folder);
    return this.keyFileMissing(f) ? this.knownKeys.any(f)?.keyId ?? null : null;
  }
  async keyFileGone(folder: string): Promise<boolean> {
    const f = this.cleanFolder(folder);
    return this.keyFileMissing(f) || (this.folderKeyFiles.has(f) && !(await this.folderKeystore.hasFile(f)));
  }
  /** 0.684.2: the person says the missing key isn't needed any more (encryption
   *  was removed on another device, or they want a new password). What's
   *  remembered may be the only copy, so it's saved first, whatever the setting. */
  async forgetMissingKey(folder: string): Promise<string> {
    const f = this.cleanFolder(folder), sk = this.knownKeys.any(f);
    if (await this.folderKeystore.hasFile(f)) throw new Error("The key file is there again. Nothing was forgotten.");
    if (!sk || !this.keyFileMissing(f)) throw new Error("There's no missing key to forget here.");
    if (!this.keyBackups) throw new Error("The old key file couldn't be saved first, so it wasn't forgotten.");
    await this.keyBackups.save(f, sk, "forgotten");
    this.knownKeys.forget(f);
    return sk.keyId;
  }
  /** The latest key file seen for `owner`, when there's none on disk. */
  private rememberedKeyFile(owner: string): StashKey | null {
    const a = this.folderKeyFiles.get(owner) ?? null, b = this.knownKeys.any(owner);
    return a && b && a.keyId === b.keyId ? (laterFile(b, a) ? b : a) : a ?? b;
  }

  /** 0.684.0: the backups `folder` can go back to, newest first. */
  async keyBackupsFor(folder: string): Promise<KeyBackup[]> {
    const owner = this.keyOwner(folder);
    const id = owner === null ? null : this.rememberedKeyFile(owner)?.keyId;
    return id && this.keyBackups ? await this.keyBackups.of(id) : [];
  }

  async forgetReplacedKeyBackups(folder: string): Promise<void> {
    const owner = this.owningFolder(folder), sk = owner === null ? null : this.folderKeyFiles.get(owner);
    if (!sk || owner === null || !this.keyBackups) return;
    // 0.684.3: not those of a key another folder (a duplicate) still uses, nor
    // (0.684.4) of one that was forgotten: they can be the last copy.
    const used = new Set([...this.folderKeyFiles.values()].map((k) => k.keyId)), drop: string[] = [];
    const lastUsed = async (id: string): Promise<boolean> => {
      for (const [f] of this.knownKeys.sameKeyElsewhere(owner, id)) if (f !== null && await this.app.vault.adapter.exists(f || "/")) return true;
      return false;
    };
    for (const { keyId: id } of previousKeysOf(sk)) {
      if (used.has(id) || await lastUsed(id)) continue;
      if (!(await this.keyBackups.of(id)).some((b) => b.before === "forgotten")) drop.push(id);
    }
    await this.keyBackups.forget(drop);
  }

  /** 0.684.0 (RL-7): "Go back to an earlier password": `secret` opened this
   *  folder's key file before some change; make it open the folder again. It's
   *  written as a new change, so every device takes it. It needs no open folder
   *  (the earlier lock holds the same key) and opens none. What the folder has now
   *  of the other kind stays as it is: going back to a password keeps a recovery
   *  key made since, and doesn't bring one back that was removed. With no key file
   *  on disk, the last one this device saw stands for it (0.684.1), and what opens
   *  that one puts it back. Throws, with nothing changed, when it can't. */
  async goBackToSecret(folder: string, secret: string): Promise<{ kind: "password" | "recovery"; at: string; copyCurrent: boolean }> {
    const f = this.cleanFolder(folder);
    await this.loadCurrentKeyFor(f);
    const owner = this.keyOwner(f);
    if (owner === null) throw new Error("This folder has no key.");
    const disk = await this.folderKeystore.read(owner), current = disk ?? this.rememberedKeyFile(owner);
    const keyId = current?.keyId;
    if (!keyId || this.retiredKeyIds().has(keyId) || this.rejectedKeys.has(keyId)) throw new Error("This folder's key file isn't one Stashpad uses here. Nothing was changed.");
    const canonical = normalizeRecoveryKey(secret);
    const tries = canonical && canonical !== secret ? [canonical, secret] : [secret];
    const opens = async (slots: StashKeySlot[]): Promise<{ slot: StashKeySlot; dek: Uint8Array } | null> => {
      for (const slot of slots) for (const pw of tries) {
        const dek = await decryptStash(fromB64(slot.wrapped), pw).catch(() => null);
        if (dek?.length === DEK_LEN) return { slot, dek };
        dek?.fill(0);
      }
      return null;
    };
    const tried = new Set<string>();
    const untried = (sk: StashKey): StashKeySlot[] => sk.slots.filter((s) => !!s && typeof s.wrapped === "string" && !tried.has(s.wrapped) && !!tried.add(s.wrapped));
    // With no file on disk: the last one that was confirmed counts too, since the
    // later one may be a file whose signature turns out to be wrong.
    const known = disk ? null : this.knownKeys.any(owner);
    const live = [current, known].filter((k): k is StashKey => k?.keyId === keyId);
    let now: { slot: StashKeySlot; dek: Uint8Array } | null = null, nowIn: StashKey | null = null;
    for (const k of live) {
      now = await opens(untried(k).filter((s) => !s.label?.startsWith("[deprecated]")));
      if (now) { nowIn = k; break; }
    }
    if (now && disk) { now.dek.fill(0); throw new Error("That one opens the folder now, so there's nothing to go back to."); }
    let hit: { slot: StashKeySlot; dek: Uint8Array } | null = now, from: Pick<KeyBackup, "at" | "file"> | null = now && nowIn ? { at: nowIn.updatedAt ?? nowIn.createdAt, file: nowIn } : null;
    if (!hit) for (const b of await this.keyBackups?.of(keyId) ?? []) {
      hit = await opens(untried(b.file));
      if (hit) { from = b; break; }
    }
    if (!hit || !from) {
      for (const old of current ? previousKeysOf(current) : []) for (const b of await this.keyBackups?.of(old.keyId) ?? []) {
        const was = await opens(untried(b.file));
        if (was) { was.dek.fill(0); throw new Error("That's from before the folder's key was replaced. Replacing the key shuts out everything that opened it before, so there's no going back to it."); }
      }
      throw new Error("That doesn't open any earlier version of this folder's key on this device. Check it and try again.");
    }
    const dek = hit.dek;
    let signer: KeySigner, base: StashKey | null = current;
    try {
      const open = this.sessionKey(owner);
      if (open && !open.every((b, i) => b === dek[i])) throw new Error("That opens a different key than this folder's. Nothing was changed.");
      signer = await keySigner(dek);
      if (disk) base = (await this.putBackIfDoubted(owner, disk, dek, "base")).good ?? disk;
      else for (const k of live) if (await checkKeyFile(k, signer) !== "bad") { base = k; break; }
    } finally { dek.fill(0); }
    // A file that wasn't made with this key has nothing to keep.
    const good = base && await checkKeyFile(base, signer) !== "bad" ? base : null;
    if (base) await this.backUpKey(owner, base, "earlier password");
    const back: StashKeySlot = { ...hit.slot, label: hit.slot.label?.replace(/^\[deprecated\] /, "") || "Folder password" };
    // A secure folder's generated key has no mark while it's the only lock, and is
    // the only recovery lock it can have: a recovery password from before it was
    // converted comes back as its password.
    const secure = this.secureMarkNames(owner, current ?? from.file), RK = { label: RECOVERY_KEY_LABEL, recovery: true, recoveryKey: true };
    if (secure && canonical) Object.assign(back, RK);
    else if (secure && back.recovery) { delete back.recovery; delete back.recoveryKey; back.label = OWN_PASSWORD_LABEL; }
    const kind = back.recovery ? "recovery" as const : "password" as const;
    const trusted = await checkKeyFile(from.file, signer) !== "bad" ? from.file.slots.filter((s) => !s.label?.startsWith("[deprecated]")) : [];
    const others = (slots: StashKeySlot[]): StashKeySlot[] => slots.filter((s) => !!s && !!s.recovery !== !!back.recovery && s.wrapped !== back.wrapped && !s.label?.startsWith("[deprecated]") && (!secure || !s.recovery || s.recoveryKey === true));
    let kept = others(good?.slots ?? []);
    if (secure && kind === "password" && !kept.length && good?.slots.length === 1 && !ownPasswordOnly(good, this.ownPasswordKeyIds())) kept = [{ ...good.slots[0], ...RK }];
    const rest = good ? kept : others(trusted);
    if (secure && !rest.length) { delete back.recovery; delete back.recoveryKey; }   // alone again: no mark
    const next: StashKey = { ...(good ?? from.file), folderPath: owner, slots: kind === "recovery" ? [...rest, back] : [back, ...rest] };
    if (disk && base) await this.refuseIfKeyFileChanged(owner, base);
    else if (await this.folderKeystore.read(owner) || !(await this.app.vault.adapter.exists(owner))) throw new Error("This folder's key file arrived (or the folder moved) while this was running. Nothing was changed; try again.");
    this.rememberKeyFolder(owner, await this.writeKeyChecked(owner, next, signer, kind === "password" ? "password" : secure ? "recovery key" : "recovery password"));
    this.noteSlotSecret(next, canonical ?? secret);
    // What this device keeps for the folder: the one that was saved here opens
    // nothing any more. (A saved recovery key still does.)
    const kcId = this.keychainIdForKey(owner, next), saved = this.rememberedFolderPassword(kcId);
    if (kind === "password" && saved && normalizeRecoveryKey(saved) === null) await this.rememberFolder(kcId, secret);
    const copy = await this.folderKeystore.bringCopyUpToDate(owner);
    return { kind, at: from.at, copyCurrent: copy === "current" };
  }

  /** `backedUp`: it dropped locks, and the file with all of them was saved first. */
  private async freshKeyFile(owner: string, forReplace: boolean): Promise<{ file: StashKey | null; backedUp?: boolean }> {
    const cached = this.folderKeyFiles.get(owner) ?? null;
    // No indexed key file (e.g. a key still served by the legacy keyfile): keep the
    // old behaviour. A disk file we haven't matched to this session's DEK is not
    // safe to build on.
    if (!cached) return { file: null };
    const disk = await this.folderKeystore.read(owner);
    const base = disk ?? cached;
    // The key file we'd build on must be the key this session's DEK came from (not
    // just the one the index last loaded: the index can move on while a session
    // stays open).
    const opened = this.folderSessionKeyIds.get(owner);
    if (opened && base.keyId !== opened) {
      throw new Error("This folder's key was replaced on another device. Restart Obsidian, unlock the folder again, then try again.");
    }
    if (!disk) return { file: cached };
    if (disk.keyId !== cached.keyId) {
      throw new Error("This folder's key was replaced on another device. Restart Obsidian, unlock the folder again, then try again.");
    }
    // 0.683.0: nor build on a file that wasn't made with the folder's key.
    const dek = opened ? this.folderSessionKeys.get(owner)?.slice() : null;
    if (!dek) return { file: disk };
    try {
      const { good, sure } = await this.putBackIfDoubted(owner, disk, dek, "base");
      // 0.683.2: Replace key takes no lock along, so it needs none checked.
      if (good || sure || forReplace) return { file: good ?? disk };
      await this.backUpKey(owner, disk, "unsigned locks");   // 0.684.0: it drops locks
      await this.refuseIfKeyFileChanged(owner, disk);        // the question can wait for an answer
      return { file: await this.keepOpenedLock(owner, disk, dek), backedUp: true };
    } finally { dek.fill(0); }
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
      const sk = await this.readPreferred(folder);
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
      const sk = await this.readPreferred(folder);
      if (sk) { found.set(folder, sk); covered.add(folder); }
    }

    if (this.unloaded) return false;
    // Invalidated while we read — returning false sends the caller to the full walk,
    // which is the correct response to "something changed under us".
    if (epoch !== this.indexEpoch) return false;
    // 0.633.0: keep a loaded key the result steps back from while its copy is
    // mid-sync. That reads the disk, so check the epoch (and unload) again after.
    const recheck: string[] = [];
    const publish = await this.withoutStepsBack(found, recheck);
    if (this.unloaded || epoch !== this.indexEpoch) return false;
    this.publishIndex(publish);                        // 0.635.0: tells onFolderKeyChanged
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
    await this.recheckStepsBack(recheck);
    return true;
  }

  /** Read the nearest `.stashkey` at or above `folder`. Bounded by path depth. */
  private async readKeyUpChain(folder: string): Promise<{ folder: string; sk: StashKey } | null> {
    let p = this.cleanFolder(folder);
    for (;;) {
      const sk = await this.readPreferred(p);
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
  async reloadFolderKey(folder: string, lookAgain = true): Promise<void> {
    if (this.unloaded) return;
    const f = this.cleanFolder(folder);
    const before = this.folderKeyFiles.get(f);
    if (!before) return;
    let disk: StashKey | null = null;
    let from: "primary" | "copy" | null = null;
    try { const r = await this.folderKeystore.readWithSource(f); disk = r?.sk ?? null; from = r?.from ?? null; } catch { return; }
    if (!disk || this.unloaded) return;
    // 0.683.6: `before` is a deleted folder's: the file that's there counts. The
    // mark stays: Obsidian reports the folder and its key file at once, and the
    // other reload holds the same `before`.
    if (this.deletedEntries.get(f) === before && disk.keyId === before.keyId) {
      if (this.folderKeyFiles.get(f) === before) this.rememberKeyFolder(f, disk);
      return;
    }
    if (await this.settleUnsure(f, before)) return;       // 0.683.1
    // Confirming round 2 (g), 0.648.10: the copy holds a key this device's
    // `.stashkey` REPLACED (another device, offline through a Replace key,
    // changed its password and its copy won the sync): put the new key back
    // as the copy now. Before, only the next start's backfill did, and
    // meanwhile every other device stepped back to the replaced key (locked
    // out where it was retired). Only that upgrade is written (upgradeOnly).
    // Confirming round 4 (g), 0.648.14: also an older revision of the same key
    // in the copy (newerKeyFile).
    // Live test of 0.648.14: after either put-back step, judge from the files as
    // they are NOW, whatever the step returned. Another reload (the copy's
    // modify event) may have read the older copy at the same moment, waited on
    // the folder's lock while this one put the newer key back, found nothing
    // left to write, and then published its stale read: the device stepped
    // back with the newer key in the copy.
    if (from === "primary") {
      try {
        const copy = await this.folderKeystore.readCopy(f);
        if (copy && newerKeyFile(disk, copy)) {
          // Confirming round 3 (g): the copy may now hold the LOADED key (a
          // later revision than `.stashkey`): judge from the files as they are
          // now, or the stale `.stashkey` would be taken as a step back.
          await this.folderKeystore.ensureCopy(f, { upgradeOnly: true, loaded: before, retired: this.retiredKeyIds() });
          const again = await this.folderKeystore.readWithSource(f);
          if (again) { disk = again.sk; from = again.from; }
        }
      } catch { /* the next reload or start tries again */ }
      if (this.unloaded) return;
    }
    // 0.669.2: from `.stashkey` too (a copy at the same older revision).
    // 0.669.5: putLoadedBack does it only for a key file opened or made here:
    // the loaded one may have merely arrived, and the good one put back by hand.
    if (isStepBack(before, disk)
      && (before.keyId === disk.keyId || this.retiredKeyIds().has(disk.keyId))) {
      // Confirming round 4 (g), 0.648.14: the copy now holds an older key file
      // than the one loaded, and `.stashkey` is older still (a device that took
      // the loaded key from the copy, not yet opened there): put the loaded key
      // back as the copy. Before, only a `.stashkey` holding the newer key ever
      // did, and the device stepped back too. For a key the loaded one REPLACED,
      // only once this device has retired it (it opened a key that replaced
      // it): a replacing key merely arriving can't be checked here and may be
      // planted, and stepping back from it stays the way out.
      try {
        const put = await this.folderKeystore.putLoadedBack(f, before, this.retiredKeyIds());
        // 0.669.2: not written (a read-only moment, a full disk): the loaded key
        // is still the newer one, so no step back; the next reload tries again.
        if (put === "failed") return;
        const again = await this.folderKeystore.readWithSource(f);
        if (again) disk = again.sk;
      } catch { /* the next reload or start tries again */ }
      if (this.unloaded) return;
    }
    // Confirming round 4 (g): never back to a key this device has retired (it
    // opened a key that replaced it): the folder would be locked here for good.
    {
      const cur = this.folderKeyFiles.get(f);
      if (cur && disk.keyId !== cur.keyId && isStepBack(cur, disk) && this.retiredKeyIds().has(disk.keyId)) {
        // 0.669.2: no file holds the loaded key: it makes the copy again
        // (ensureCopy), later: the folder may be going away on another device.
        this.scheduleCopyRecheck();
        return;
      }
    }
    // 0.633.0: a step back (an older revision, or a key the loaded one replaced)
    // is ignored only while the visible copy looks mid-sync; ask the disk now.
    const loadedThen = this.folderKeyFiles.get(f);
    let midSync = false;
    if (loadedThen && isStepBack(loadedThen, disk)) {
      try {
        const cs = await this.folderKeystore.copyState(f);
        midSync = cs.state === "arriving";
        // 0.669.4: it reads on this second look: from the start again, so an
        // older copy gets the loaded key back instead of being loaded (once).
        if (cs.state === "readable" && lookAgain) return await this.reloadFolderKey(f, false);
        // 0.669.2: judged with what was read before.
        if (cs.state === "readable" && cs.copy) disk = pickKeyFile(disk, cs.copy)?.sk ?? disk;
      } catch { midSync = false; }
      if (this.unloaded) return;
    }
    // Re-check after the reads: the walk may have dropped the key, a rename may
    // have moved it, or another reload may have loaded a newer one meanwhile.
    const now = this.folderKeyFiles.get(f);
    if (!now) return;
    if (now !== loadedThen && isStepBack(now, disk)) return;   // changed under the copy check: leave it to the next reload
    // 0.635.0: never to a replacing key this device refuses (refuseReplacement;
    // async, so the entry is checked again after).
    if (await this.refuseReplacement(f, now, disk)) return;
    if (this.unloaded || this.folderKeyFiles.get(f) !== now) return;
    // Not back while the copy is mid-sync; changed meanwhile → only a strictly
    // newer revision or a key that replaced it wins. The rules, tested:
    // shouldReloadKey (folder-keystore.ts).
    if (!shouldReloadKey(now, disk, now !== before, midSync)) return;
    // Same publish discipline as setupFolderKey: an in-flight walk may have read
    // the older file, and must not publish it over this one.
    this.indexEpoch++;
    this.rememberKeyFolder(f, disk);
  }

  private async probeFolderChain(f: string): Promise<boolean> {
    let p = f;
    let again = 3;
    while (p) {
      if (this.folderKeyFiles.has(p)) return true;      // landed via another path mid-probe
      const epoch = this.indexEpoch;
      const sk = await this.readPreferred(p);
      // 0.662.0: the index changed during the read (a folder renamed, say):
      // what was read may belong under another path now. Read again; never
      // published under the old one.
      if (epoch !== this.indexEpoch) {
        if (again-- <= 0) return false;
        p = f;
        continue;
      }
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
        const written = await this.folderKeystore.write(f, sk, null);
        const back = await this.folderKeystore.read(f);
        // Verify the primary wrap round-tripped byte-for-byte before trusting it.
        if (!back || back.slots[0]?.wrapped !== sk.slots[0].wrapped) { await this.folderKeystore.remove(f); continue; }
        this.indexEpoch++;                             // 0.294.0 (perf): see setupFolderKey
        this.rememberKeyFolder(f, written); // keyfile entry LEFT IN PLACE (backup)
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
              const sk = await this.readPreferred(folder);
              if (sk) found.set(this.cleanFolder(folder), sk);
            }
          }
          for (const sub of listing.folders ?? []) {
            if (SKIP.has(sub.split("/").pop() ?? "") || isOldCopyStaging(sub)) continue;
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
    // 0.633.0: keep a loaded key the walk steps back from while its copy is
    // mid-sync. That reads the disk, so check the epoch (and unload) again after.
    const recheck: string[] = [];
    const publish = await this.withoutStepsBack(found, recheck);
    if (this.unloaded || epoch !== this.indexEpoch) return;
    this.publishIndex(publish);                        // 0.635.0: tells onFolderKeyChanged
    this.stashKeysIndexed = true;
    // 0.487.0: a COMPLETE walk is the authoritative answer, so it replaces the
    // registry outright (not a merge — a merge would resurrect folders whose key
    // the walk proved gone) and stamps the current epoch, which is what makes the
    // fast path eligible from here on.
    this.keyFolderRegistry = new Set(found.keys());
    void this.persistKeyFolderRegistry();
    await this.recheckStepsBack(recheck);
  }

  /** Present a `.stashkey` as a FolderKeyEntry so the existing unlock/session code
   *  works unchanged. Its slots (primary + optional recovery) map to active
   *  passwordSlots; there are no `[deprecated]` slots in the new model. */
  private stashKeyToEntry(sk: StashKey, folderPath: string): FolderKeyEntry {
    return {
      keyId: sk.keyId,
      folderPath: this.cleanFolder(folderPath),
      label: sk.slots[0]?.label ?? "Folder password",
      kcId: this.keychainIdForKey(folderPath, sk),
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
    this.keepKeychainIds(ids);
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
    return [...new Set([...this.localKeychainIds(), ...(this.load().knownKeychainIds ?? [])])];
  }

  /** 0.693.3 (T3198): the same names in this vault's local storage on this device.
   *  The list in the settings syncs, and another device's replaces it whole: a
   *  password saved here was then no longer tried, and the folder asked for it. */
  private static readonly KEYCHAIN_IDS = "stashpad-keychain-ids";
  private localKeychainIds(): string[] {
    try {
      const v = this.app.loadLocalStorage(EncryptionService.KEYCHAIN_IDS) as unknown;
      return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && !!s) : [];
    } catch { return []; }
  }
  private keepKeychainIds(ids: readonly string[]): void {
    const had = this.localKeychainIds(), all = [...new Set([...had, ...ids])].filter(Boolean);
    if (all.length === had.length) return;
    try { this.app.saveLocalStorage(EncryptionService.KEYCHAIN_IDS, all); } catch { /* the settings still have them */ }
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
  owningFolder(folder: string): string | null {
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
  /** 0.637.0 (blind review round 28): every folder with its own key file. */
  ownKeyFolders(): string[] { return [...this.folderKeyFiles.keys()]; }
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
  /** 0.685.4: that key (a copy), when a folder that has it is open. */
  openKeyById(keyId: string): Uint8Array | null {
    for (const [path, sk] of this.folderKeyFiles) {
      const dek = sk.keyId === keyId ? this.getFolderKey(path) : null;
      if (dek) return dek;
    }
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
      this.dropRing(owner);                            // 0.635.0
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
    // 0.639.0 (review round 6): this device made the key with this password
    // (a lockable folder's one slot), so it knows the slot is a password if
    // the folder is converted on another device while this session is open.
    if (normalizeRecoveryKey(password) === null) this.notePasswordSeen(keyId);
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
    const written = await this.folderKeystore.write(f, sk, await keySigner(dek));
    this.noteKeyWritten(f, written, null);
    // 0.294.0 (perf): membership change — invalidate any walk in flight so its
    // (older) result set can't overwrite this brand-new key. See indexEpoch.
    this.indexEpoch++;
    this.rememberKeyFolder(f, written);
    this.folderSessionKeys.set(f, dek);
    this.folderSessionKeyIds.set(f, sk.keyId);          // 0.615.0
    this.dropRing(f);                                   // 0.635.0: a new key has no older keys
    this.onFolderKeyOpened?.(f);
    return { f, keyId: sk.keyId };
  }

  /** 0.617.1: every reason `folder` can't get a key of its own (own key, inherited
   *  key, a key file on disk the index hasn't seen, an ancestor's key file),
   *  checked without changing anything but the index (0.684.4: when nothing
   *  refuses, missing keys of folders that don't exist are saved and forgotten).
   *  Throws the user-facing reason; returns the cleaned folder path. mintFolderKey runs it; callers that
   *  must do something BEFORE minting (createSecureFolder saves its marker) run
   *  it first too, so a refusal happens before they change anything. */
  async assertFolderCanGetKey(folder: string): Promise<string> {
    await this.refresh();
    // 0.142.3: a folder key stands alone — no vault-wide encryption required. The
    // `.stashkey` is self-contained (mint DEK → wrap under the folder password →
    // write into the folder), so this can be the FIRST encryption in the vault.
    const f = this.cleanFolder(folder);
    if (this.hasOwnFolderKey(f)) throw new Error("This folder already has its own key.");
    // 0.684.2: a new key would write over the last copy of the old one.
    const missing = await this.missingKeyOwner(f);
    if (missing !== null) throw new Error(`${missing === f ? "This folder" : `A parent folder (“${missing.split("/").pop() || "vault root"}”)`} had a password before, and its key file is missing. In Settings → Encryption, pick that folder and bring the key file back, or forget the old key first.`);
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
    // 0.684.4: nothing refuses any more. A folder that isn't there (deleted while
    // Obsidian was closed), this one or a parent, has no notes waiting for its
    // missing key: that key is saved and forgotten before the folder is made again.
    for (const p of this.withParents(f)) {
      if (this.keyFileMissing(p) && !(await this.app.vault.adapter.exists(p || "/"))) await this.forgetMissingKey(p);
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
    // 0.639.0 (review round 8): this device made the one slot with a
    // generated key, so a planted converted entry can't make it read as "a
    // password alone" here (generatedSeenKeyIds).
    this.noteGeneratedSeen(keyId);
    const kcId = folderKeychainId(f, keyId, this.vaultTagValue());
    await this.rememberFolder(kcId, recoveryKey);
    await this.rememberFolder(recoveryKeychainId(kcId), recoveryKey);
    const savedToKeychain = this.rememberedFolderPassword(recoveryKeychainId(kcId)) === recoveryKey;
    return { recoveryKey, keyId, savedToKeychain };
  }

  // 0.708.0 (RL-17), "Open the old copy as a new folder…" (secure-old-copy.ts).

  /** The old key file Replace key parked at `path` that `secret` opens (a
   *  recovery key in any spelling), with its key. Null: it doesn't. Throws when
   *  that couldn't be checked (KEY_CHECK_FAILED). The caller zeroes `dek`. */
  async openParkedKey(path: string, secret: string): Promise<{ file: StashKey; dek: Uint8Array; slot: string } | null> {
    const file = await this.folderKeystore.readAt(path);
    if (!file) return null;
    const canonical = normalizeRecoveryKey(secret);
    let unsure: unknown = null;
    for (const pw of canonical && canonical !== secret ? [canonical, secret] : [secret]) {
      for (const s of file.slots) {
        if (s.label?.startsWith("[deprecated]")) continue;
        try {
          const dek = await this.folderKeystore.unlockStrict({ ...file, slots: [s] }, pw);
          if (dek) return { file, dek, slot: s.id };
        } catch (e) { unsure = e; }
      }
    }
    if (unsure) throw unsure as Error;
    return null;
  }

  /** 0.708.1: is there a key file at `path` that can be read as one? */
  async hasParkedKey(path: string): Promise<boolean> { return (await this.folderKeystore.readAt(path)) !== null; }

  /** When the parked key `keyId` of `folder` was replaced, if a key file says. */
  async parkedKeyReplacedOn(folder: string, keyId: string, parked: readonly string[]): Promise<string | null> {
    const files = await Promise.all([this.folderKeystore.read(this.cleanFolder(folder)), ...parked.map((p) => this.folderKeystore.readAt(p))]);
    return replacedOn(keyId, files.filter((k): k is StashKey => !!k));
  }

  /** Write the key file of a copy being built in `staging`, which will be
   *  `folder`: the parked key's bytes and locks under the new id `keyId`. One
   *  that doesn't match its signature keeps only the lock that was opened. */
  async writeCopiedKey(staging: string, folder: string, parked: { file: StashKey; dek: Uint8Array; slot: string }, keyId: string): Promise<StashKey> {
    const signer = await keySigner(parked.dek);
    const only = await checkKeyFile(parked.file, signer) === "bad" ? parked.slot : null;
    return this.folderKeystore.write(staging, copiedKeyFile(parked.file, { keyId, folder, now: new Date().toISOString(), only }), signer);
  }

  /** The copy is in place at `folder`: its key counts from now on. */
  copiedKeyPlaced(folder: string, written: StashKey): void {
    const f = this.cleanFolder(folder);
    this.noteKeyWritten(f, written, null);
    this.rememberKeyFolder(f, written);
  }

  /** 0.620.0: the key file `folder` itself has on this device (not inherited)
   *  is the key a secure mark names (`keyId`). Lets the secure hold keep a
   *  folder whose own key this device holds, whatever another device removed.
   *  0.633.0: or a key that replaced it (Replace key leaves the marks naming
   *  the folder's first key; see secureMarkNames). Was `ownKeyFileId(f) === k`. */
  ownKeyFileMatchesMark(folder: string, keyId: string): boolean {
    const sk = this.folderKeyFiles.get(this.cleanFolder(folder));
    return !!sk && !!keyId && (sk.keyId === keyId || supersedes(sk, keyId));
  }

  /** 0.648.0 (review round 1): does `folder`'s OWN key file, read from disk
   *  now (not the index), hold one of `keyIds` or a key that replaced one?
   *  For "forget this secure marker": the index can miss a key copy that has
   *  just synced in (reloadFolderKey ignores folders it doesn't know yet, and
   *  the next walk can be a minute away). A file that can't be read: true
   *  (the safe answer for that caller: "it may be a real secure folder"). */
  async folderKeyOnDiskNames(folder: string, keyIds: readonly string[]): Promise<boolean> {
    const f = this.cleanFolder(folder);
    let sk: StashKey | null = null;
    try { sk = await this.folderKeystore.read(f); }
    catch { return true; }
    if (!sk) {
      try { return await this.folderKeystore.hasFile(f); } catch { return true; }   // there but unreadable
    }
    const line = keyLineage(sk);
    return keyIds.some((id) => line.includes(id));
  }

  /** True if `folder` is (or is inside) a secure folder: its key-owning folder
   *  carries the secure marker for the key it has now. */
  isSecureFolderKey(folder: string): boolean {
    const owner = this.owningFolder(folder);
    const sk = owner ? this.folderKeyFiles.get(owner) : null;
    return !!owner && !!sk && this.secureMarkNames(owner, sk);
  }

  /** 0.633.0: the folder's secure mark names this key, or a key this key
   *  replaced. Replace key (step 7) makes a new key id but leaves the marks (the
   *  synced marker, the Home mark) naming the folder's first key: changing them
   *  would let a device whose settings arrived before the new key file see a mark
   *  naming a key it doesn't have, and treat the folder as an ordinary lockable
   *  one. A key that says it replaced the marked key is that folder's key. */
  private secureMarkNames(folder: string, sk: Pick<StashKey, "keyId"> & { replaces?: unknown }): boolean {
    return keyLineage(sk).some((id) => this.isSecureFolder(folder, id));
  }

  /** The loaded key file for `folder` if it is the key `keyId`, else just the id
   *  (no `replaces` line to go on). For callers that hold an entry, not a file. */
  private loadedKeyFile(folder: string, keyId: string): Pick<StashKey, "keyId"> & { replaces?: unknown } {
    const sk = this.folderKeyFiles.get(this.cleanFolder(folder));
    return sk && sk.keyId === keyId ? sk : { keyId };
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
    // 0.635.0: with copies of the older keys (Replace key's ring), for reading
    // notes and files still sealed with one. The caller zeroes all of them.
    const previous = (this.folderSessionRings.get(owner) ?? []).map((k) => ({ keyId: k.keyId, dek: k.dek.slice() }));
    return { keyId, dek: dek.slice(), previous };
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

  /** 0.639.0 (review round 65): for blocking the unlock window's Forget: a
   *  recovery key may be saved on this device. Keychain reads are tried
   *  twice (strict); one that still fails counts as "may" (the safe side
   *  here: Forget would remove what could be its only copy). */
  mayHoldRecoveryKey(folder: string): boolean {
    const f = this.cleanFolder(folder);
    const entry = this.folderKeyEntry(f);
    if (!entry) return false;
    const loaded = this.folderKeyFiles.get(entry.folderPath);
    try { return this.savedRecoveryKeyStrings(entry, loaded?.keyId ?? entry.keyId, true).length > 0; }
    catch { return true; }
  }

  /** 0.634.0: the secure folder `folder` belongs to has a password of the
   *  person's own next to its recovery key (from the key file loaded here; no
   *  disk read). False for anything that isn't a secure folder's key. */
  secureHasOwnPassword(folder: string): boolean {
    if (!this.isSecureFolderKey(folder)) return false;
    const owner = this.owningFolder(folder);
    const sk = owner ? this.folderKeyFiles.get(owner) : null;
    return !!sk && hasOwnPassword(sk);
  }

  /** 0.639.0: the key ids of folders made secure by converting them
   *  (settings.convertedSecureFolders, read through convertedKeyIdsOf). Set
   *  by the plugin at load; empty until then. */
  convertedKeyIds: () => ReadonlySet<string> = () => new Set<string>();

  /** 0.639.0 (blind review round 1): key ids whose ONE slot this device has
   *  seen opened by a secret that isn't a recovery key. A generated recovery
   *  key always has the recovery-key form (normalizeRecoveryKey), so such a
   *  slot is a password: a converted folder's, known here even where the
   *  converted list hasn't synced (plugin settings not synced, while the
   *  vault's files are). In this vault's local storage on this device (never
   *  synced; key ids aren't secret). A key id never goes from "a password
   *  alone" to "a generated key alone": only Replace key makes a generated key
   *  alone, under a new id. */
  private static readonly PASSWORD_ONLY_KEYS = "stashpad-password-only-keys";
  /** Review round 29: this run's latest observation per key id, kept in
   *  memory too (as retiredThisRun), so a local-storage write that fails
   *  (quota: it's shared with every plugin) can't make this run forget it and
   *  offer "Set your own password…" on a converted folder. */
  private seenThisRun = new Map<string, "password" | "generated">();
  private readSeen(storeKey: string): Set<string> {
    try {
      const v = this.app.loadLocalStorage(storeKey) as unknown;
      return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    } catch { return new Set(); }
  }
  private storeSeen(storeKey: string, keyId: string, on: boolean): void {
    const s = this.readSeen(storeKey);
    if (s.has(keyId) === on) return;
    if (on) s.add(keyId); else s.delete(keyId);
    try { this.app.saveLocalStorage(storeKey, [...s]); } catch { /* seenThisRun still has it */ }
  }
  private passwordSeenKeyIds(): Set<string> {
    const s = this.readSeen(EncryptionService.PASSWORD_ONLY_KEYS);
    for (const [id, k] of this.seenThisRun) { if (k === "password") s.add(id); else s.delete(id); }
    return s;
  }
  private notePasswordSeen(keyId: string): void {
    // Round 25: the latest observation wins (a lockable folder's password can
    // change form under the same key id): drop any "generated" note first.
    this.seenThisRun.set(keyId, "password");
    this.storeSeen(EncryptionService.GENERATED_ONLY_KEYS, keyId, false);
    this.storeSeen(EncryptionService.PASSWORD_ONLY_KEYS, keyId, true);
  }
  /** 0.639.0 (review round 26): after a key's one slot was locked with
   *  `secret` here (a password change), note what that slot now is. Keys with
   *  more than one slot aren't noted (as at unlock). */
  private noteSlotSecret(sk: StashKey, secret: string): void {
    if (!Array.isArray(sk.slots) || sk.slots.length !== 1) return;
    if (normalizeRecoveryKey(secret) === null) this.notePasswordSeen(sk.keyId);
    else this.noteGeneratedSeen(sk.keyId);
  }
  /** 0.639.0 (review round 6): the opposite evidence: key ids whose ONE slot
   *  this device has seen opened by a secret in recovery-key form, i.e. a
   *  generated recovery key. It overrides the synced converted list (which
   *  could be planted): such a key is never read as "a password alone".
   *  Device-local, like passwordSeenKeyIds. */
  private static readonly GENERATED_ONLY_KEYS = "stashpad-generated-only-keys";
  private generatedSeenKeyIds(): Set<string> {
    const s = this.readSeen(EncryptionService.GENERATED_ONLY_KEYS);
    for (const [id, k] of this.seenThisRun) { if (k === "generated") s.add(id); else s.delete(id); }
    return s;
  }
  private noteGeneratedSeen(keyId: string): void {
    // Round 25: the latest observation wins (see notePasswordSeen).
    this.seenThisRun.set(keyId, "generated");
    this.storeSeen(EncryptionService.PASSWORD_ONLY_KEYS, keyId, false);
    this.storeSeen(EncryptionService.GENERATED_ONLY_KEYS, keyId, true);
  }
  /** The key ids ownPasswordOnly may read as "the one slot is a password":
   *  the converted list, plus what this device has seen a password open,
   *  minus what it has seen a recovery key open (round 6). */
  private ownPasswordKeyIds(): ReadonlySet<string> {
    const out = new Set(this.convertedKeyIds());
    for (const id of this.passwordSeenKeyIds()) out.add(id);
    for (const id of this.generatedSeenKeyIds()) out.delete(id);
    return out;
  }

  /** 0.639.0: the secure folder `folder` belongs to opens with the person's
   *  own password and has no recovery key: a converted folder nobody has made
   *  a recovery key for yet (ownPasswordOnly; from the key file loaded here,
   *  no disk read). False for anything that isn't a secure folder's key. */
  secureNoRecoveryKey(folder: string): boolean {
    if (!this.isSecureFolderKey(folder)) return false;
    const owner = this.owningFolder(folder);
    const sk = owner ? this.folderKeyFiles.get(owner) : null;
    return !!sk && ownPasswordOnly(sk, this.ownPasswordKeyIds());
  }

  // ---- 0.637.0: Convert to secure folder (src/secure-convert-run.ts) ------
  // The folder keeps its key file exactly as it is: the conversion only adds
  // the secure marker naming this key id, so these read, never write, the key.

  /** The folder's OWN key file (not inherited) as the conversion needs it:
   *  its key id, and whether it carries a recovery password (a second lock,
   *  which secure folders don't use). Null when the folder has no key file of
   *  its own loaded here, or one whose id a secure note couldn't name. */
  convertKeyInfo(folder: string): { keyId: string; recoveryPassword: boolean } | null {
    const sk = this.folderKeyFiles.get(this.cleanFolder(folder));
    if (!sk || !isSecureKeyId(sk.keyId)) return null;
    const slots = Array.isArray(sk.slots) ? sk.slots : [];
    return { keyId: sk.keyId, recoveryPassword: slots.length !== 1 || slots.some((s) => !s || s.recovery === true || s.recoveryKey === true) };
  }

  /** The keychain id this device saves the folder's password under, as the
   *  folder is marked right now (the lockable name before the switch, the
   *  secure name after). Null without an own key file. */
  keychainIdNow(folder: string): string | null {
    const f = this.cleanFolder(folder);
    const sk = this.folderKeyFiles.get(f);
    return sk ? this.keychainIdForKey(f, sk) : null;
  }

  /** After the switch: the folder's key is named the secure way in the
   *  keychain now, so this device's saved password (saved under `before`,
   *  the name keychainIdNow gave before the switch) is copied to the secure
   *  name, read back, and only then is the old entry parked (the no-delete
   *  policy). Nothing saved here: nothing to do.
   *  0.639.0: no longer also copied to the recovery entry (`-rk`). A
   *  converted folder has no recovery key (ownPasswordOnly), and the copy
   *  made "Show recovery key" show the password as if it were one. Copies
   *  0.637/0.638 left there are ignored (recoveryKeyCandidates). */
  async carrySavedPasswordToSecure(folder: string, before: string | null): Promise<void> {
    const f = this.cleanFolder(folder);
    if (!before) return;
    const pw = this.rememberedFolderPassword(before);
    if (!pw) return;
    const now = this.keychainIdNow(f);
    if (!now || now === before) return;
    if (!this.rememberedFolderPassword(now)) await this.rememberFolder(now, pw);
    if (this.rememberedFolderPassword(now) !== pw) return;    // kept the old one: it still works for nothing, but costs nothing
    try { await this.parkThenSet(before, ""); } catch { /* best effort */ }
  }

  /** 0.634.0 (secure folders step 7, design §4 "Changing the password", Q2-A):
   *  "Set your own password". Locks the folder's key with `password` as well
   *  as its recovery key, then saves the password in this device's keychain.
   *  Instant: no note is rewritten, the key itself doesn't change. Doing it
   *  again changes the password; the recovery key's lock is always kept
   *  (FolderKeystore.setOwnPassword). Throws (nothing changed) when it isn't a
   *  secure folder, the folder isn't open, the password breaks the rules
   *  (securePasswordProblem) or the key file has a shape it can't read safely.
   *
   *  Keychain order matters. While the generated key is the only password, the
   *  unlock entry holds it and "Show recovery key" may be finding it THERE
   *  (or under the folder's old name after a rename). So before the unlock
   *  entry gets the new password, the recovery key is found (checked against
   *  the key file) and saved in the `-rk` entry if that doesn't hold it yet.
   *  The unlock entry gets the password only if this device already keeps the
   *  folder's password there. Returns whether the recovery key was found on
   *  this device, and what happened in the keychain.
   *
   *  0.639.0: a converted folder with no recovery key (ownPasswordOnly, read
   *  from the key file on disk now) gets its one slot REPLACED instead
   *  (FolderKeystore.replaceOwnPasswordOnly): there's no recovery key to keep,
   *  and setOwnPassword would take the old password for one. `noRecoveryKey`
   *  in the result says which way it went, for the notice. */
  async setSecureFolderPassword(folder: string, password: string, opts: { remember?: boolean; keepSaved?: boolean } = {}): Promise<{ changed: boolean; recoveryKeyHere: boolean; noRecoveryKey: boolean; keychain: "saved" | "not-kept" | "failed" | "kept"; copyCurrent: boolean; copyElsewhere: boolean }> {
    const problem = securePasswordProblem(password);
    if (problem) throw new Error(problem);
    const f = this.cleanFolder(folder);
    // Re-read the key file first (savedRecoveryKey refreshes and reloads it),
    // so the checks below run against the key on disk now.
    const recoveryKey = await this.savedRecoveryKey(f);
    const entry = this.folderKeyEntry(f);
    if (!entry) throw new Error("This folder has no key.");
    if (!this.isSecureFolderKey(f)) throw new Error("This isn't a secure folder.");
    const owner = entry.folderPath;
    // A COPY, taken now: the session's own array is zeroed if the folder locks
    // (idle, background, Lock) during the awaits below, and wrapping that
    // would lock an all-zero key under the new password.
    const dek = this.sessionKey(owner)?.slice() ?? null;   // never a session from a replaced key
    if (!dek) throw new Error("Open this folder first, then set its password.");
    let next: StashKey, changed: boolean, kcId: string, base: string, sk: StashKey | null, noRk: boolean, signer: KeySigner;
    try {
      signer = await keySigner(dek);
      sk = await this.freshKeyFor(owner, "password");   // fresh from disk; refuses a key replaced elsewhere
      if (!sk) throw new Error("This folder's key file isn't on this device.");
      base = JSON.stringify(sk);
      noRk = ownPasswordOnly(sk, this.ownPasswordKeyIds());
      if (noRk) await this.refuseIfGeneratedKey(entry, sk);   // blind review round 2
      changed = hasOwnPassword(sk) || noRk;
      next = noRk
        ? await this.folderKeystore.replaceOwnPasswordOnly(sk, dek, password)   // 0.639.0: weak lock → throws
        : await this.folderKeystore.setOwnPassword(sk, dek, password);   // throws on an unknown slot shape or a weak lock
      kcId = this.keychainIdForKey(owner, sk);
    } finally { dek.fill(0); }
    // Review round 2: what the unlock entry holds now, read so that a failed
    // read can't look like "empty". A key-shaped value that savedRecoveryKey
    // didn't confirm (its Argon2id check failed for a moment, or a read
    // failed) may be the only copy "Show recovery key" can find here:
    // overwriting it would park it under an id it never reads. Refuse.
    const ss = this.secretStore();
    let cur: string | null = null;
    // Round 46: a second try; an entry that fails both times can never be
    // read (by "Show recovery key" or auto-unlock either), so it's empty here.
    if (ss) {
      try { cur = ss.getSecret(kcId) || null; }
      catch { try { cur = ss.getSecret(kcId) || null; } catch { cur = null; } }
    }
    // 0.634.1: `opts.keepSaved` = the person chose "Keep the saved one" in the
    // unlock window of this same flow (the Forgot link): the keychain isn't
    // touched at all, so none of the keychain checks apply.
    const writeKeychain = !opts.keepSaved;
    // 0.639.0: with no recovery key there's none to protect: the unlock entry
    // holds the person's password, whatever it looks like.
    // (Rounds 8 and 2's "couldn't read" refusals went in round 46: a read is
    // tried twice, and one that fails both times can't be read by anything.)
    if (writeKeychain && !noRk && cur !== null && normalizeRecoveryKey(cur) !== null && cur !== recoveryKey) {
      throw new Error("Stashpad couldn't confirm the recovery key saved on this device just now, so your password wasn't set (“Show recovery key” could stop working here). Nothing was changed; try again.");
    }
    // Does this device keep the folder's password (decides the unlock-entry
    // write below; secureKeychainKeeps tells the window the same)?
    // - Review round 2: only a device that already keeps it gets the new
    //   password; one where the person chose not to (unticked "Remember on
    //   this device" and typed it each time) stays that way.
    // - Round 3: the recovery key saved here counts (auto-unlock's sweep
    //   finds it under `-rk` or an old name, so the device opens by itself).
    // - Round 4: so does this key's unlock entry under an OLD folder name.
    // - Round 5: `opts.remember === false` (the box unticked in this same
    //   Forgot flow): only the current entry or a saved recovery key counts.
    // - Round 6: an old-name entry counts only if it still opens the key (a
    //   stale one, which auto-unlock tried and failed with, mustn't overrule
    //   the person's choice later). Checked against the key BEFORE the change,
    //   and before the checks below, so its Argon2id runs don't widen the gap
    //   between "the key file is unchanged" and the write.
    // - Round 42: a recovery key saved here counts only while auto-unlock's
    //   sweep may use it (the key isn't marked forgotten here): after Make
    //   on a device that doesn't keep the password, then Skip, the key stays
    //   in `-rk` with the sweep off, and counting it saved the new password
    //   and turned the sweep back on (the folder started opening by itself).
    const rkCounts = this.savedRecoveryKeyUsedHere(f, entry.keyId);   // round 58
    const keeps = !!cur || (!!recoveryKey && rkCounts) || (opts.remember === false
      ? this.recoveryKeyCountsHere(f)
      : await this.keychainKeepsFolder(f, kcId, sk, { strict: true }));   // round 44
    // The folder moved (renamed, here or by sync) during the awaits above:
    // writing to `owner` would leave a key file at the old path. Changing
    // nothing is the safe answer; the person can simply try again.
    if (this.folderKeyEntry(f)?.folderPath !== owner || !(await this.app.vault.adapter.exists(owner))) {
      throw new Error("The folder moved while its password was being set. Nothing was changed; try again.");
    }
    // Blind review: the key file changed during the slow lock step (another
    // device's password change arriving by sync). write() would put this one
    // over it without a word, and that device's saved password would quietly
    // stop working. Refuse; trying again builds on the new file.
    const now = await this.folderKeystore.read(owner);
    if (!now || JSON.stringify(now) !== base) {
      throw new Error("This folder's key file changed while the password was being set (probably from another device). Nothing was changed; try again.");
    }
    if (recoveryKey && writeKeychain && keeps) {
      const rkId = recoveryKeychainId(kcId);
      if (this.rememberedFolderPassword(rkId) !== recoveryKey) await this.rememberFolder(rkId, recoveryKey);
      // Blind review: rememberFolder swallows keychain errors. Without the key
      // in `-rk`, overwriting the unlock entry would leave it only under a
      // parked id, which "Show recovery key" doesn't look at.
      if (this.rememberedFolderPassword(rkId) !== recoveryKey) {
        throw new Error("The recovery key couldn't be saved in this device's keychain, so your password wasn't set (“Show recovery key” would stop working here). Nothing was changed.");
      }
    }
    // Review round 29: write() can throw with the new file in place (placed,
    // the read-back failed, and putting the old one back failed too), and
    // with no recovery key (noRk) the new password is then the ONLY way in.
    // So, as Make does (rounds 3/18/20), read the hidden file (or, on a device
    // that has none, the visible copy) before saying nothing changed. Landed:
    // finish here (index, keychain) and say so; not readable: say it's unknown.
    let partial: Error | null = null;
    const textBefore = await this.folderKeystore.readPrimaryText(owner);   // round 39
    let written: StashKey = next;
    try { written = await this.folderKeystore.write(owner, next, signer); }
    catch (e) {
      const newIds = next.slots.map((s) => s?.id).filter((id) => !!id && !(sk?.slots ?? []).some((o) => o?.id === id));
      // Round 36: no hidden file after the write means nothing was written
      // (write() places it before anything else), even when the visible copy
      // can't be read (write() refuses over a copy that may be mid-sync).
      let disk: StashKey | null = null, noneWritten = false;
      try {
        if (await this.folderKeystore.hasPrimary(owner)) disk = await this.folderKeystore.readPrimary(owner);
        else { noneWritten = true; disk = await this.folderKeystore.readCopy(owner); }
      } catch { disk = null; }
      // Round 39: the hidden file's text unchanged = nothing was written,
      // even when it doesn't parse (damaged before; the copy in use).
      if (textBefore !== null && (await this.folderKeystore.readPrimaryText(owner)) === textBefore) noneWritten = true;
      if (wroteNothing(e)) noneWritten = true;             // round 49: write() says it changed nothing
      const onDisk = (id: string | undefined): boolean => !!disk && disk.slots.some((s) => !!s && s.id === id);
      if (noneWritten) {
        throw new Error(nothingWrittenMessage(e));        // nothing was written (round 44: its own words)
      } else if (disk && disk.keyId === next.keyId && newIds.length && newIds.every(onDisk)) {
        written = disk;
        partial = new Error(`Your new password is now in effect for this folder, but its key file couldn't be fully saved (${(e as Error)?.message ?? "error"}). Set the same new password again to finish.`);
      } else if (disk && !newIds.some(onDisk)) {
        throw new Error(nothingWrittenMessage(e));        // didn't land: nothing changed
      } else {
        throw new Error(`Stashpad couldn't tell whether your new password was saved (${(e as Error)?.message ?? "error"}). The folder may now open with the new password rather than the old one; set the same new password again to finish.`);
      }
    }
    this.noteKeyWritten(owner, written, "password");
    this.rememberKeyFolder(owner, written);
    this.noteSlotSecret(next, password);                 // round 26 (a one-slot key only)
    let keychain: "saved" | "not-kept" | "failed" | "kept";
    if (!writeKeychain) keychain = "kept";
    else if (!ss) keychain = "failed";
    else if (!keeps) keychain = "not-kept";
    else {
      await this.rememberFolder(kcId, password);
      keychain = this.rememberedFolderPassword(kcId) === password ? "saved" : "failed";
      if (keychain === "saved") this.setKeyForgotten(entry.keyId, false);   // 0.634.1: saved again here
    }
    if (partial) throw partial;                          // round 29: after the local steps
    // Confirming round (g): write() doesn't fail when only the visible copy
    // (the file sync carries) couldn't be written, and nothing at startup
    // brings an older copy of the same key forward. The new password then
    // never left this device, with copy-only devices (or a fresh install)
    // still on the old one, and for a folder with no recovery key that old
    // password is the only way in there. Tried once more here, and the
    // result goes in the notice (as Make a recovery key and Replace key do).
    // copyElsewhere (fix review 7): the copy holds another device's change,
    // so setting the password again here won't help until sync settles.
    const copy = await this.folderKeystore.bringCopyUpToDate(owner);
    // "Show recovery key" finds unchecked candidates too (under the folder's
    // old name); the notice mustn't say it won't work when one is there.
    return { changed, recoveryKeyHere: !noRk && (!!recoveryKey || this.hasSavedRecoveryKey(f)), noRecoveryKey: noRk, keychain, copyCurrent: copy === "current", copyElsewhere: copy === "elsewhere" };
  }

  /** 0.639.0: "Make a recovery key…" for an OPEN secure folder that opens
   *  with the person's own password and has no recovery key (a converted
   *  folder: ownPasswordOnly). Locks the folder's key with a new generated
   *  recovery key as well (FolderKeystore.addRecoveryKey): nothing is
   *  re-encrypted and the password keeps working. From then on the folder has
   *  0.634.0's "own password + recovery key" shape.
   *
   *  Order, each step refusing (nothing changed) on failure:
   *  1. a secure folder with its own key here, unlocked, keychain available;
   *  2. the key file on disk is the session's key (freshKeyFor) and is the
   *     password alone (re-checked on that fresh copy);
   *  3. the new slot is built;
   *  4. the folder hasn't moved and the key file hasn't changed meanwhile;
   *  5. this device's keychain gets the recovery key (`-rk`), read back: it
   *     must never exist only on the screen that shows it next;
   *  6. the key file is written (both copies) and indexed. If that fails the
   *     `-rk` entry is put back as it was, or emptied (round 42: without
   *     parking the unused new key, which opens nothing; parked only if
   *     that plain write fails).
   *  Returns the recovery key (the caller shows the §5 screen with it, never
   *  stores it) and whether this device had been told to forget the folder's
   *  secrets (0.634.1), so the caller can forget them again once it's saved. */
  async addSecureRecoveryKey(folder: string, opts: { beforeWrite?: (info: { keepsHere: boolean; keyId: string }) => Promise<void>; afterRollback?: (keyId: string) => Promise<void> } = {}): Promise<{ recoveryKey: string; wasForgotten: boolean; keyId: string; copyPending: boolean; copyStale: boolean; copyUnknown: boolean; slotId: string; copyText: string | null }> {
    const f = this.cleanFolder(folder);
    await this.loadCurrentKeyFor(f);
    const entry = this.folderKeyEntry(f);
    if (!entry) throw new Error("This folder has no key.");
    if (!this.isSecureFolderKey(f)) throw new Error("This isn't a secure folder.");
    const owner = entry.folderPath;
    if (owner !== f) throw new Error("Make the recovery key from the secure folder itself.");
    if (this.rejectedKeys.has(entry.keyId)) throw new Error("This folder's key file was refused on this device. Nothing was changed.");
    const ss = this.secretStore();
    if (!ss) throw new Error("This device's keychain isn't available, so the recovery key couldn't be kept safe here. Nothing was changed.");
    // A COPY (as setSecureFolderPassword): a lock during the awaits zeroes
    // the session's own array.
    const dek = this.sessionKey(owner)?.slice() ?? null;
    if (!dek) throw new Error("Open this folder first, then make its recovery key.");
    const recoveryKey = generateRecoveryKey();
    let next: StashKey, kcId: string, base: string, keyId: string, fresh: StashKey, signer: KeySigner;
    try {
      signer = await keySigner(dek);
      const sk = await this.freshKeyFor(owner, "recovery key");   // fresh from disk; refuses a key replaced elsewhere
      if (!sk) throw new Error("This folder's key file isn't on this device.");
      if (!ownPasswordOnly(sk, this.ownPasswordKeyIds())) throw new Error(NOT_PASSWORD_ONLY);
      await this.refuseIfGeneratedKey(entry, sk);         // blind review round 3
      base = JSON.stringify(sk);
      keyId = sk.keyId;
      fresh = sk;
      next = await this.folderKeystore.addRecoveryKey(sk, dek, recoveryKey);
      kcId = this.keychainIdForKey(owner, sk);
    } finally { dek.fill(0); }
    // Blind review round 4: does this device keep the folder's password?
    // Checked BEFORE the `-rk` entry exists (it would count itself). On one
    // that doesn't (the person types it each time), the recovery key saved
    // below would be found by auto-unlock's sweep and the folder would start
    // opening by itself. So such a device is handled like one told to forget
    // the folder's secrets (0.634.1): no sweep, and the key is kept only
    // until it's checked as saved elsewhere (the caller's
    // forgetSecureKeyWhenSaved), as Replace key does.
    // Round 13: the keychain must answer first. Its readers return "nothing
    // saved" on an error, which would read a device that keeps the password
    // as one that doesn't (then a forget after saving would remove it), as
    // setSecureFolderPassword guards too.
    // Round 46: read twice; an entry that fails both times can never be
    // read, so it's empty to auto-unlock too (rememberedFolderPassword), and
    // refusing would block Make for good with advice that can't help.
    try { ss.getSecret(kcId); }
    catch {
      try { ss.getSecret(kcId); }
      catch { /* unreadable for good: read as empty below, as auto-unlock does */ }
    }
    const keepsHere = await this.keychainKeepsFolder(f, kcId, fresh, { likeAutoUnlock: true });   // rounds 27, 28, 30
    // Round 10: marked before the `-rk` write below, not after the key file:
    // a quit in between mustn't leave a key auto-unlock's sweep would use on a
    // device that doesn't keep the password. Harmless if this then fails (the
    // mark only stops that sweep, which such a device has no use for).
    // Round 11: taken back if this call then changes nothing (a refusal
    // below, or a write that's rolled back), unless the device was already
    // marked: a stray mark would later read as "you chose to forget it here".
    const markedBefore = this.forgottenKeyIds().has(keyId);
    const unmark = (): void => { if (!keepsHere && !markedBefore) this.setKeyForgotten(keyId, false); };
    // Round 30: the mark must last past a restart (the `-rk` entry does), so
    // a local storage that won't take it (full) refuses Make.
    if (!keepsHere && !this.setKeyForgotten(keyId, true)) {
      unmark();
      throw new Error("This device couldn't save one of its settings just now (its storage may be full), so no recovery key was made. Nothing was changed; try again.");
    }
    // 4. Moved, or changed (another device) during the slow step: refuse.
    // Round 21: an error from the check itself takes the mark back too.
    let moved = true;
    try { moved = this.folderKeyEntry(f)?.folderPath !== owner || !(await this.app.vault.adapter.exists(owner)); }
    catch (e) { unmark(); throw new Error(`The folder couldn't be checked just now (${(e as Error)?.message ?? "error"}). Nothing was changed; try again.`); }
    if (moved) {
      unmark();
      throw new Error("The folder moved while its recovery key was being made. Nothing was changed; try again.");
    }
    // Round 52: the visible copy as it was BEFORE Make. Make's second write
    // and "Write it again" go ahead only while the copy is still exactly
    // this: anything else must not be written over. Round 55: read BEFORE
    // the "key file unchanged" check just below, so a change that landed in
    // the copy before this read makes that check refuse rather than becoming
    // the baseline (one landing after it is the Known same-moment race,
    // which write() itself would also write over).
    const copyBefore = await this.folderKeystore.readCopyText(owner);
    const now = await this.folderKeystore.read(owner);
    if (!now || JSON.stringify(now) !== base) {
      unmark();
      throw new Error("This folder's key file changed while its recovery key was being made (probably from another device). Nothing was changed; try again.");
    }
    // 5. The keychain, before the key file holds the new lock.
    const rkId = recoveryKeychainId(kcId);
    let before: string | null = null;
    try { before = ss.getSecret(rkId) || null; } catch { before = null; }
    await this.rememberFolder(rkId, recoveryKey);
    if (this.rememberedFolderPassword(rkId) !== recoveryKey) {
      unmark();
      throw new Error("The recovery key couldn't be saved in this device's keychain. Nothing was changed.");
    }
    // Round 7: the caller's last step before the key file (it marks the
    // reminder pending), so a quit or a failure from here on can't leave a
    // live recovery key nobody is reminded about. Its failure doesn't stop
    // the write (the screen that follows records the answer anyway).
    // Round 8: it also learns whether this device keeps the password, so the
    // caller can arrange the forget-after-saving now: a double failure below
    // (write and read-back) rethrows, and the screen that would set it never
    // shows.
    if (opts.beforeWrite) { try { await opts.beforeWrite({ keepsHere, keyId }); } catch { /* see above */ } }
    // 6. The key file and the index.
    let written: StashKey = next;
    let copyPending = false;
    const textBefore = await this.folderKeystore.readPrimaryText(owner);   // round 39
    let copyStale = false;
    try { written = await this.folderKeystore.write(owner, next, signer); }
    catch (e) {
      // Blind review round 3: write() can throw with the new file on disk
      // (placed, the read-back failed, and putting the old one back failed
      // too). Look before rolling back: if the new lock is there, the key is
      // live and its keychain copy must stay.
      const newSlotId = next.slots[next.slots.length - 1]?.id;
      // Round 18: the hidden primary alone (write() puts it first; read()
      // could return the older visible copy and wrongly say it didn't land).
      // Round 20: on a device that has no primary at all (it only ever had
      // the visible copy, as Obsidian Sync carries), write() never placed
      // one, so the copy is the file that says nothing changed.
      // Round 36: and with no hidden file after the write, nothing was
      // written at all (write() places it first), even when the copy can't
      // be read (write() refuses over a copy that may be mid-sync): roll back.
      let disk: StashKey | null = null, noneWritten = false;
      try {
        if (await this.folderKeystore.hasPrimary(owner)) disk = await this.folderKeystore.readPrimary(owner);
        else { noneWritten = true; disk = await this.folderKeystore.readCopy(owner); }
      } catch { disk = null; }
      // Round 39: the hidden file's text unchanged = nothing was written,
      // even when it doesn't parse (damaged before; the copy in use).
      if (textBefore !== null && (await this.folderKeystore.readPrimaryText(owner)) === textBefore) noneWritten = true;
      if (wroteNothing(e)) noneWritten = true;             // round 49: write() says it changed nothing
      // Round 4: a file that can't be read now may still hold the new lock;
      // only a readable file without it proves the write didn't land, so
      // only then is the entry put back (a spare key in the keychain costs
      // nothing; a live lock whose key is gone can't be shown again).
      if (noneWritten || (disk && !(disk.keyId === next.keyId && disk.slots.some((s) => !!s && s.id === newSlotId)))) {
        // The new key opens nothing. Round 9: the caller undoes what
        // beforeWrite did (the reminder record, a forget it arranged).
        // Round 42: the entry goes back to what it held, or to empty, WITHOUT
        // parking the unused key: it opens nothing (the readable file has no
        // such lock, or nothing was written), and a parked copy read as "a
        // password saved here" in the unlock window and cost the sweep an
        // Argon2id run each time. Parked as before only if the plain write fails.
        try { const store = this.secretStore(); if (!store) throw new Error("no keychain"); await store.setSecret(rkId, before ?? ""); }
        catch { await this.rememberFolder(rkId, before ?? ""); }
        unmark();
        // Rounds 16/22 limited this to "both files still name this key", to
        // protect the synced record it used to write. Round 60: since round
        // 57 afterRollback only drops this device's own forget-after-saving
        // (for the key its own key-line check names), and that guard only
        // skipped the clean-up when a file couldn't be read.
        if (opts.afterRollback) { try { await opts.afterRollback(keyId); } catch { /* best effort */ } }
        throw new Error(nothingWrittenMessage(e));   // round 44
      }
      // Round 6: unknown whether the lock landed; the key stays in `-rk`, so
      // a device that doesn't keep the password still mustn't sweep it.
      // Round 10: already marked above. Round 14: say the outcome is unknown,
      // not that it failed (the lock may be on disk).
      if (!disk) throw new Error(MAKE_RK_UNKNOWN);
      written = disk;
      // Round 38: write() threw before the visible copy (the file that syncs)
      // was written, so other devices would never get the new lock. Write
      // it all once more; if that fails too, the caller says how to finish.
      // Round 52: only while the copy is still the pre-Make file.
      // Round 54: a copy that can't be read now or before isn't "the same".
      const copyNow = await this.folderKeystore.readCopyText(owner);
      if (copyBefore === undefined || copyNow === undefined) copyPending = true;
      else if (copyNow !== copyBefore) { copyPending = true; copyStale = true; }
      else {
        try { written = await this.folderKeystore.write(owner, disk, signer); }
        catch (e2) {
          copyPending = true;
          // Round 56: a failed second write is read back too: if it left the
          // hidden file without the new lock (or unreadable), the outcome is
          // unknown, not "made" (the key stays in `-rk`, as round 6).
          if (!wroteNothing(e2)) {
            let again: StashKey | null = null;
            try { again = await this.folderKeystore.readPrimary(owner); } catch { again = null; }
            if (!(again && again.keyId === next.keyId && again.slots.some((s) => !!s && s.id === newSlotId))) throw new Error(MAKE_RK_UNKNOWN);
          }
        }
      }
    }
    // Round 40: write() never fails for the visible copy (it logs and goes
    // on), so check that copy has the new lock, whichever way it got here.
    // Round 51: ONE read of the copy decides both whether it lacks the new
    // lock and the baseline "Write it again" compares against; with two, a
    // change from another device landing in between became the baseline.
    const copyRaw = await this.folderKeystore.readCopyText(owner);
    if (!copyPending) {
      const lastId = next.slots[next.slots.length - 1]?.id;
      const copy = this.folderKeystore.parseKeyText(copyRaw);
      if (!copy || copy.keyId !== keyId || !copy.slots.some((s) => !!s && s.id === lastId)) copyPending = true;
    }
    this.noteKeyWritten(owner, written, "recovery key");
    this.rememberKeyFolder(owner, written);
    // Round 44: by what this device does, not the mark alone: a mark left by
    // a Forget whose keychain removal failed sits next to an entry that still
    // opens the folder (keepsHere), and arranging the forget-after-saving
    // again would remove that working password on "I saved it".
    const wasForgotten = !keepsHere;
    // Round 41: the copy as Make leaves it ("Write it again" goes ahead only
    // while it's still exactly this: anything else changed it since).
    // Round 52: and the baseline is the PRE-Make copy: a copy that lacks the
    // new lock and isn't that file any more was changed elsewhere (copyStale:
    // no button, the caller says so).
    // Round 53: only a VALID key file counts as "changed elsewhere"; a copy
    // that doesn't parse is this write's own damage (a half-written copy),
    // which the button may write over while it's still exactly that text.
    // Round 54: a copy that couldn't be read (now, or before Make) leaves no
    // baseline to go by: no button (it could write over a change it can't
    // see); the caller says it couldn't be checked (copyUnknown).
    const copyUnknown = copyPending && !copyStale && (copyBefore === undefined || copyRaw === undefined);
    // Round 63: a copy that was there before Make and is gone now was removed
    // elsewhere (Make's own write never deletes it): changed elsewhere too.
    if (copyPending && !copyUnknown && copyRaw !== copyBefore && (this.folderKeystore.parseKeyText(copyRaw) !== null || (copyBefore !== null && copyRaw === null))) copyStale = true;
    const copyText = copyPending && !copyStale && !copyUnknown ? (copyRaw ?? null) : null;
    return { recoveryKey, wasForgotten, keyId, copyPending, copyStale, copyUnknown, slotId: next.slots[next.slots.length - 1]?.id ?? "", copyText };   // round 32: keyId = the key the answer is about
  }

  /** 0.635.0 (secure folders step 7, design §4 "Replace key", Q1-A, Q2-A):
   *  give an OPEN secure folder a new folder key. The new key is locked with a
   *  NEW recovery key (always) and with `password` when one is given (the
   *  person's new own password; the caller requires one when the folder has
   *  one now), carries every older key locked under it (so notes still sealed
   *  with an old key keep opening), names the key it replaces, and proves it
   *  was made with it. Nothing is re-encrypted here: that's the caller's next
   *  step (secure-rekey.ts), one file at a time.
   *
   *  Order, each step refusing (nothing changed) on failure:
   *  1. the folder is a secure folder with its own key here, unlocked;
   *  2. the key file on disk is the session's key (freshKeyFor);
   *  3. every older key it carries opens (else the replacement would drop one);
   *  4. `password` breaks no rule and doesn't open the CURRENT key (a leaked
   *     password must not carry over);
   *  5. the new key is built (Argon2id for the password);
   *  6. the folder hasn't moved and the key file hasn't changed meanwhile;
   *  7. `parkOldKey` keeps a copy of the old key file (the caller writes it
   *     into `_old-key/`, next to the old copies of the files);
   *  8. this device's keychain gets the new recovery key (`-rk`) and the
   *     unlock entry (the password, or the recovery key), both read back: the
   *     new key must never exist only on the screen that shows it next;
   *  9. the key file is written (the copy too: it replaces the old key, so
   *     write() moves the visible copy on) and indexed; the session switches
   *     to the new key with the whole ring;
   *  10. the old key's entries here are parked (never deleted).
   *  Returns the new recovery key (the caller shows the §5 screen with it,
   *  never stores it) and both key ids. */
  async replaceSecureFolderKey(folder: string, password: string | null, opts: { parkOldKey: (owner: string, old: StashKey) => Promise<string | null | void> }): Promise<{ recoveryKey: string; oldKeyId: string; newKeyId: string; copyCurrent: boolean; wasForgotten: boolean }> {
    if (password) { const problem = securePasswordProblem(password); if (problem) throw new Error(problem); }
    const f = this.cleanFolder(folder);
    await this.loadCurrentKeyFor(f);
    const entry = this.folderKeyEntry(f);
    if (!entry) throw new Error("This folder has no key.");
    if (!this.isSecureFolderKey(f)) throw new Error("This isn't a secure folder.");
    const owner = entry.folderPath;
    if (owner !== f) throw new Error("Replace the key from the secure folder itself.");
    if (this.rejectedKeys.has(entry.keyId)) throw new Error("This folder's key file was refused on this device. Nothing was changed.");
    const ss = this.secretStore();
    if (!ss) throw new Error("This device's keychain isn't available, so the new key couldn't be kept safe here. Nothing was changed.");
    // A COPY (as setSecureFolderPassword): a lock during the awaits zeroes the
    // session's own array. `live` is that array: if it's gone by the end (the
    // folder was locked meanwhile), the new key isn't left unlocked either.
    const live = this.sessionKey(owner);
    const dek = live?.slice() ?? null;
    if (!dek) throw new Error("Open this folder first, then replace its key.");
    let ring: RingKey[] = [];
    let built: { sk: StashKey; dek: Uint8Array } | null = null;
    let old: StashKey | null = null;
    let base = "";
    const recoveryKey = generateRecoveryKey();
    try {
      old = await this.freshKeyFor(owner, "key");             // refuses a key replaced elsewhere
      if (!old) throw new Error("This folder's key file isn't on this device.");
      base = JSON.stringify(old);
      const prev = await unwrapPreviousKeys(old, dek);
      ring = [{ keyId: old.keyId, dek: dek.slice() }, ...prev.keys];
      if (prev.failed.length) throw new Error("One of this folder's older keys couldn't be opened, so its key can't be replaced safely. Nothing was changed.");
      if (password) {
        const opensOld = await this.folderKeystore.unlock(old, password);
        if (opensOld) { opensOld.fill(0); throw new Error("That password opens this folder's key now. Choose one you've never used for it: the point of a new key is that an old password stops working."); }
      }
      built = await buildReplacementKey(old, ring, { recoveryKey, password, folderPath: owner });
    } catch (e) {
      for (const k of ring) k.dek.fill(0);
      built?.dek.fill(0);
      throw e;
    } finally { dek.fill(0); }
    const next = built.sk;
    const fail = (msg: string): never => {
      for (const k of ring) k.dek.fill(0);
      built.dek.fill(0);
      throw new Error(msg);
    };
    // 6. Moved, or changed (another device) during the slow steps: refuse.
    // (Review round 1: inside a try, so a read that throws still zeroes the
    // keys through fail().)
    let moved = false, changed = false;
    try {
      moved = this.folderKeyEntry(f)?.folderPath !== owner || !(await this.app.vault.adapter.exists(owner));
      if (!moved) {
        const now = await this.folderKeystore.read(owner);
        changed = !now || JSON.stringify(now) !== base;
      }
    } catch (e) { fail(`The folder couldn't be checked just now (${(e as Error)?.message ?? "error"}). Nothing was changed; try again.`); }
    if (moved) fail("The folder moved while its key was being replaced. Nothing was changed; try again.");
    if (changed) fail("This folder's key file changed while its key was being replaced (probably from another device). Nothing was changed; try again.");
    // 7. The old key file, kept with the old copies.
    let parked: string | null = null;
    try { parked = (await opts.parkOldKey(owner, old)) ?? null; }
    catch (e) { fail(`A copy of the old key file couldn't be kept (${(e as Error).message}). Nothing was changed.`); }
    // 0.648.0 (review round 1): a failure from here on removes that copy
    // again before saying "Nothing was changed": it is the CURRENT key with
    // its current password slots, in a synced folder, and would outlive a
    // later password change (the "old" password keeps opening the folder).
    const failParked = async (msg: string): Promise<never> => {
      if (parked) { try { await this.app.vault.adapter.remove(parked); } catch (e) { console.warn("[Stashpad] couldn't remove the parked copy of the key file after a failed Replace key", e); } }
      return fail(msg);
    };
    // 8. The keychain, before the key file exists.
    const kcNew = this.keychainIdForKey(owner, next);
    const rkNew = recoveryKeychainId(kcNew);
    const kcOld = this.keychainIdForKey(owner, old);
    if (kcNew === kcOld || rkNew === recoveryKeychainId(kcOld)) await failParked("The new key's keychain name matched the old one's. Nothing was changed; try again.");
    await this.rememberFolder(rkNew, recoveryKey);
    await this.rememberFolder(kcNew, password ?? recoveryKey);
    if (this.rememberedFolderPassword(rkNew) !== recoveryKey || this.rememberedFolderPassword(kcNew) !== (password ?? recoveryKey)) {
      await failParked("The new key couldn't be saved in this device's keychain. Nothing was changed.");
    }
    // 9. The key file, the index, the session.
    // Round 2 (g): write() can throw with the new key file in place (placed,
    // the read-back failed, and putting the old one back failed too). Its
    // recovery key would then be on no screen and "Nothing was changed"
    // wrong. So, as Change password does (round 29), read the hidden file
    // first: the new key there = carry on (the caller shows the recovery key;
    // the copy is checked below); can't tell = say so.
    const textBefore = await this.folderKeystore.readPrimaryText(owner);
    let written: StashKey = next;
    try { written = await this.folderKeystore.write(owner, next, await keySigner(built.dek)); }
    catch (e) {
      const msg = (e as Error)?.message ?? "error";
      let landed = false, unknown = false;
      if (!wroteNothing(e) && !(textBefore !== null && (await this.folderKeystore.readPrimaryText(owner)) === textBefore)) {
        try {
          // No hidden file after the write: nothing was written (write()
          // puts it first). The old key there: put back.
          if (await this.folderKeystore.hasPrimary(owner)) {
            const disk = await this.folderKeystore.readPrimary(owner);
            if (disk?.keyId === next.keyId) { landed = true; written = disk; }
            else if (disk?.keyId !== old.keyId) unknown = true;
          }
        } catch { unknown = true; }
      }
      if (unknown) await failParked(`Stashpad couldn't read this folder's key file back after writing its new key (${msg}), so it can't tell whether the key was replaced. The new recovery key is kept in this device's keychain: restart Obsidian, then use “Show recovery key” in Encryption settings to save it. If the folder still opens with its old password or recovery key, nothing changed.`);
      if (!landed) await failParked(nothingWrittenMessage(e));
      console.warn("[Stashpad] the new key file is in place, but writing it reported an error", e);
    }
    this.noteKeyWritten(owner, written, null);
    this.rememberKeyFolder(owner, written);
    if (this.folderSessionKeys.get(owner) === live) {
      this.folderSessionKeys.get(owner)?.fill(0);
      this.folderSessionKeys.set(owner, built.dek);
      this.folderSessionKeyIds.set(owner, next.keyId);
      this.dropRing(owner);
      this.folderSessionRings.set(owner, ring);
    } else {
      // Locked during the steps above (the Lock command): stays locked. The
      // new key is in place; it opens with the new password or recovery key.
      built.dek.fill(0);
      for (const k of ring) k.dek.fill(0);
    }
    // 10. The old keys are retired on this device and their saved values
    // removed (review round 2: parked copies were still swept).
    await this.retireReplacedKeys(owner, next.keyId, ring.map((k) => k.keyId));
    // Review round 1: write() never fails because of the visible copy (the
    // hidden `.stashkey` is what this device needs), but the copy is the only
    // file Obsidian Sync carries. Without it, files encrypted again with the
    // new key would reach devices that can't get the key. The caller re-encrypts
    // only when the copy holds the new key.
    const copyCurrent = await this.keyCopyHolds(owner, next.keyId);
    // 0.634.1 interplay: "Forget it on this device" is kept per key id, so the
    // new key doesn't carry it. The new secrets were saved above all the same
    // (the new key must never exist only on screen); the caller forgets them
    // again once the person has checked the new recovery key is saved.
    const wasForgotten = this.forgottenKeyIds().has(old.keyId);
    // 0.639.0 (review round 9): a new key with one slot is a generated key,
    // and this device just made it: noted, so a planted converted entry can't
    // make it read as "a password alone" here before it's next unlocked.
    if (next.slots.length === 1) this.noteGeneratedSeen(next.keyId);
    return { recoveryKey, oldKeyId: old.keyId, newKeyId: next.keyId, copyCurrent, wasForgotten };
  }

  /** 0.635.0 (review round 1): the folder's visible key copy (the file sync
   *  carries) holds key `keyId`; when it doesn't, one repair is tried
   *  (FolderKeystore.ensureCopy creates a missing copy or brings forward one
   *  holding a key this one replaced). */
  private async keyCopyHolds(owner: string, keyId: string): Promise<boolean> {
    const holds = async (): Promise<boolean> => {
      try { return (await this.folderKeystore.readCopy(owner))?.keyId === keyId; } catch { return false; }
    };
    if (await holds()) return true;
    try { await this.folderKeystore.ensureCopy(owner, { loaded: this.loadedHere(owner), retired: this.retiredKeyIds() }); } catch { /* checked below */ }
    return holds();
  }

  /** 0.635.0 (review round 1): before re-encrypting `folder`'s files with its
   *  current key: the visible key copy holds that key, so other devices can
   *  get it (see keyCopyHolds). */
  async secureKeyCopyCurrent(folder: string): Promise<boolean> {
    const f = this.cleanFolder(folder);
    const sk = this.folderKeyFiles.get(f);
    return !!sk && this.keyCopyHolds(f, sk.keyId);
  }

  /** 0.635.0: the key ids that seal what's in `folder`'s secure folder now:
   *  its current key first, then every key it replaced (newest first). Null
   *  when it isn't a secure folder's own key here. For the recovery-key
   *  reminder (keySavePending) and the Replace key UI. */
  secureKeyLine(folder: string): string[] | null {
    const f = this.cleanFolder(folder);
    if (!this.hasOwnFolderKey(f) || !this.isSecureFolderKey(f)) return null;
    const sk = this.folderKeyFiles.get(f);
    return sk ? [sk.keyId, ...replacedIds(sk).reverse()] : null;
  }

  /** Confirming round 2 (h), 0.648.17: the key file in `folder` itself (its
   *  key id first, then the ids it replaced, newest first), with NO
   *  secure-marker check (unlike secureKeyLine): for settling which synced
   *  marker a renamed folder keeps, while the marker at its new path may be
   *  the wrong one. Confirming round 3 (h), 0.648.18: read from the DISK (the
   *  `.stashkey` or its copy, as a reload picks them), not the index: the
   *  index can still hold the key of a folder deleted at that path until its
   *  next walk, and a folder moved by sync (followMovedFolder) isn't re-keyed
   *  there at all. Null when no key file there reads (absent or unreadable). */
  async keyFileLineOnDisk(folder: string): Promise<string[] | null> {
    try {
      const r = await this.folderKeystore.readWithSource(this.cleanFolder(folder));
      return r ? [r.sk.keyId, ...replacedIds(r.sk).reverse()] : null;
    } catch { return null; }
  }

  /** 0.639.0 (review round 39): write the folder's key file again (both
   *  copies) from the hidden one, which this device uses, so the synced copy
   *  catches up after Make's write landed only in the hidden file.
   *  Round 40: only the key file Make wrote (`keyId` with the slot `slotId`),
   *  and only while it's the newest of the two files: a newer copy is a
   *  later change from another device (a password change there), which
   *  writing this over would undo (REWRITE_STALE). Then the copy is read back:
   *  write() doesn't fail for it. "current": the copy had caught up already.
   *  Round 41: "newest" by revision can't be trusted (every failed write here
   *  raises the hidden file's revision), so the copy must be EXACTLY what it
   *  was when Make finished (`made.copyText`): any change to it since came
   *  from somewhere else. And the folder is found by its key, not its path
   *  (a rename since would leave a button that never works). */
  /** 0.639.0 (review round 66): the folder whose key file (loaded on this
   *  device) is the key `keyId`, at its path NOW, or null. */
  folderOfKeyFile(keyId: string): string | null {
    for (const [p, sk] of this.folderKeyFiles) if (sk.keyId === keyId) return p;
    return null;
  }

  async rewriteKeyFile(made: { keyId: string; slotId: string; copyText: string | null }): Promise<"written" | "current"> {
    const owner = this.folderOfKeyFile(made.keyId);
    if (!owner) throw new Error(REWRITE_STALE);
    const hasMade = (k: StashKey | null): boolean => !!k && k.keyId === made.keyId && k.slots.some((s) => !!s && s.id === made.slotId);
    const primary = await this.folderKeystore.readPrimary(owner);
    if (!primary) throw new Error("This folder's key file couldn't be read just now. Nothing was changed; try again later.");
    if (!hasMade(primary)) throw new Error(REWRITE_STALE);
    const copy = await this.folderKeystore.readCopy(owner);
    if (copy && hasMade(copy) && JSON.stringify(copy.slots) === JSON.stringify(primary.slots)) return "current";
    // Round 48: a copy holding another key that this one doesn't replace is
    // left alone by write() on purpose, so writing could never fix it (the
    // button would come back forever).
    if (copy && copy.keyId !== made.keyId) throw new Error(REWRITE_STALE);
    // Round 54: a copy that can't be read just now is "try again", not "changed".
    const copyNowText = await this.folderKeystore.readCopyText(owner);
    if (copyNowText === undefined) throw new Error("The copy that syncs to your other devices couldn't be read just now. Try again in a moment.");
    if (copyNowText !== made.copyText) throw new Error(REWRITE_STALE);
    // Round 63: the folder must still be there (a write would recreate it).
    if (!(await this.app.vault.adapter.exists(owner))) throw new Error(REWRITE_STALE);
    // 0.683.0: the file as it is, to the copy: nothing in it changes, and a new
    // number would need the folder's key to sign it.
    const put = await this.folderKeystore.bringCopyUpToDate(owner);
    if (put === "elsewhere") throw new Error(REWRITE_STALE);
    if (put === "failed") throw new Error("Stashpad couldn't save this folder's key file just now (it may still be arriving by sync). Try again in a few minutes.");
    this.rememberKeyFolder(owner, primary);
    const after = await this.folderKeystore.readCopy(owner);
    if (!hasMade(after) || JSON.stringify(after?.slots) !== JSON.stringify(primary.slots)) {
      throw new Error("The copy that syncs to your other devices still couldn't be written.");
    }
    return "written";
  }

  /** 0.639.0 (review round 42): a recovery key saved on this device makes the
   *  folder open by itself only through auto-unlock's sweep, which doesn't run
   *  for a key marked forgotten here (Make on a device that doesn't keep the
   *  password, a forget); so it counts as "this device keeps it" only then. */
  private recoveryKeyCountsHere(f: string): boolean {
    const keyId = this.folderKeyEntry(f)?.keyId;
    return !!keyId && this.savedRecoveryKeyUsedHere(f, keyId) && this.hasSavedRecoveryKey(f);
  }
  /** 0.639.0 (review round 58): auto-unlock uses this key's saved recovery
   *  key: through the sweep, which a forgotten mark stops; but a key that
   *  replaced another gets its own `-rk` tried first, mark or not
   *  (tryAutoUnlockFolder), unless this device refused that key file. */
  private savedRecoveryKeyUsedHere(f: string, keyId: string): boolean {
    const entry = this.folderKeyEntry(f);
    const sk = entry ? this.folderKeyFiles.get(entry.folderPath) : undefined;
    if (sk && sk.keyId === keyId && replacedIds(sk).length) return !this.rejectedKeys.has(keyId);
    return !this.forgottenKeyIds().has(keyId);
  }

  /** 0.639.0 (review round 33): the id of the key unlocked on this device for
   *  the folder with its own key at `folder`, or null. */
  unlockedKeyIdOf(folder: string): string | null {
    return this.folderSessionKeyIds.get(this.cleanFolder(folder)) ?? null;
  }
  /** 0.639.0 (review round 33): where the key `keyId` is unlocked on this
   *  device NOW (renameFolderPath moves it with its folder), or null. */
  unlockedPathOfKey(keyId: string): string | null {
    for (const [p, id] of this.folderSessionKeyIds) if (id === keyId) return p;
    return null;
  }

  /** 0.634.0: this device keeps `folder`'s password in its keychain (for the
   *  set-password window's wording; setSecureFolderPassword uses the same
   *  rule). True when any of these holds something:
   *  - the unlock entry under the folder's current name;
   *  - its unlock entry under an OLD name (review round 4: keychain ids carry
   *    the folder's path and don't move on a rename; a secure folder's id
   *    ends `-<vault tag>-<key id 6>`, so any known id with that ending is
   *    this key's unlock entry; `-rk` and parked `-r<stamp>` ids end
   *    differently), when it still opens the key (round 6);
   *  - the recovery key saved here (review round 3: auto-unlock's sweep finds
   *    it under `-rk` or an old name, so the device opens by itself anyway).
   *  Async: the old-name check runs Argon2id (only when such an entry exists). */
  async secureKeychainKeeps(folder: string, opts: { remember?: boolean } = {}): Promise<boolean> {
    const f = this.cleanFolder(folder);
    // Review round 7: the key file as it is on disk now, as the save sees it
    // (a change from another device may not have reached the index yet).
    await this.loadCurrentKeyFor(f);
    const entry = this.folderKeyEntry(f);
    if (!entry) return false;
    const kcId = this.folderKcIdFor(entry);
    // Same as setSecureFolderPassword: a box unticked in this flow leaves only
    // the current entry (or a recovery key saved here) counting.
    if (opts.remember === false) return this.isFolderRemembered(kcId) || this.recoveryKeyCountsHere(f);
    return this.keychainKeepsFolder(f, kcId, this.folderKeyFiles.get(entry.folderPath) ?? null);
  }
  private async keychainKeepsFolder(f: string, kcId: string, sk: StashKey | null, opts: { likeAutoUnlock?: boolean; strict?: boolean } = {}): Promise<boolean> {
    const tried = new Set<string>();                    // review round 7: one Argon2id run per value
    // Round 34: for Make, a check that couldn't run (Argon2id short of memory)
    // throws (KEY_CHECK_FAILED) rather than reading as "doesn't open", which
    // would arrange a forget of a password this device does keep. Round 44:
    // `strict` does the same for Change password's own check (without Make's
    // extra rules): read as "not kept", the new password went unsaved.
    const opens = (key: StashKey, v: string): Promise<Uint8Array | null> =>
      opts.likeAutoUnlock || opts.strict ? this.folderKeystore.unlockStrict(key, v) : this.folderKeystore.unlock(key, v);
    // Round 35: likewise a keychain read that throws: for Make it's "couldn't
    // check", not "nothing saved" (the other callers keep reading it as empty).
    // Round 45: read twice before giving up. A one-off failure is retried;
    // an entry that fails both times is read as empty, as auto-unlock's sweep
    // reads it (so it can't be what opens the folder by itself), instead of
    // refusing for good over, say, another folder's damaged entry.
    const read = (id: string): string | null => {
      const store = this.secretStore();
      if (!store) return null;
      try { return store.getSecret(id) || null; }
      catch {
        if (!(opts.likeAutoUnlock || opts.strict)) return null;
        try { return store.getSecret(id) || null; } catch { return null; }
      }
    };
    if (this.recoveryKeyCountsHere(f)) return true;      // round 42: not while the sweep is off
    // `likeAutoUnlock` (Make a recovery key only, round 30): answer exactly as
    // auto-unlock would, at its cost (rounds 27 and 28 below).
    // Round 28: the current entry counts only while it still opens the key. A
    // stale one (the password changed elsewhere and the person chose "Keep the
    // saved one", or a failed keychain write) means the person types the
    // password here; counting it would leave auto-unlock's sweep free to find
    // the new recovery key and open the folder with it.
    // The other callers keep the plain check, so the password window's words
    // and setSecureFolderPassword's own `!!cur` still agree.
    if (opts.likeAutoUnlock && sk) {
      const cur = read(kcId);
      if (cur) {
        tried.add(cur);
        const d = await opens(sk, cur);
        if (d) { d.fill(0); return true; }
      }
    } else if (this.isFolderRemembered(kcId)) return true;
    // 0.639.0 (review round 11): a converted folder whose password this
    // device saved while it was a lockable folder, under the lockable-style
    // name (no vault tag). Opening the folder here copies it to the secure
    // name but leaves the old entry, and "Forget it on this device" doesn't
    // reach it, so (round 12) it counts only while it still opens this key
    // and the key isn't marked forgotten here. Only a converted folder can
    // have one: a folder created secure was never lockable. One Argon2id run.
    // Round 20: only a name THIS vault wrote (its known ids, which auto-unlock
    // sweeps): on a phone the keychain is shared by every vault, and a copied
    // vault where the folder is still lockable has the very same name.
    const lockId = sk ? this.folderKcId(this.cleanFolder(f), sk.keyId) : "";
    if (sk && !this.forgottenKeyIds().has(sk.keyId) && this.keychainCandidateIds().includes(lockId)) {
      const old = read(lockId);
      if (old) {
        const d = await opens(sk, old);
        if (d) { d.fill(0); return true; }
      }
    }
    // `sp-<path>-<vault tag>-<key6>`: the path part can be empty after
    // cleaning (a name with no a–z / 0–9, e.g. "日記"), leaving 3 parts
    // (review round 5: this was `< 4`).
    const parts = kcId.split("-");
    const ss = this.secretStore();
    if (parts.length < 3 || !sk || !ss) return false;
    const tail = `-${parts.slice(-2).join("-")}`;
    // Round 46: like auto-unlock's sweep (which is what uses these entries),
    // not for a key marked forgotten here.
    const forgottenHere = this.forgottenKeyIds().has(sk.keyId);
    for (const id of forgottenHere ? [] : this.keychainCandidateIds()) {
      if (id === kcId || !id.endsWith(tail)) continue;
      let v: string | null = null;
      v = read(id);
      if (!v || tried.has(v)) continue;
      tried.add(v);
      // Review round 6: only an entry that still opens the key. A stale one
      // (the password was changed elsewhere since) is what auto-unlock tried
      // and failed with; counting it would overrule the person's choice.
      const dek = await opens(sk, v);
      if (dek) { dek.fill(0); return true; }
    }
    // Round 27: auto-unlock's sweep (tryAutoUnlockFolder) opens a folder with
    // ANY value saved here, e.g. another folder's entry holding the same
    // password, or a parked copy. A device where that works opens the folder
    // by itself, so it keeps it too (answering no would make "Make a recovery
    // key…" stop that sweep). Same limits as the sweep: none for a key marked
    // forgotten here, none for a key that says it replaced another (that one
    // gets only its own entries). One Argon2id run per value not tried above.
    // Round 30: Make only. The password windows ask before they open and again
    // on submit, where many saved values would mean seconds with nothing on
    // screen; there a device that opened the folder only through another
    // folder's copy of the same password doesn't get the new one saved (as
    // before 0.639.0: that copy stops opening it once the password changes).
    if (!opts.likeAutoUnlock || this.forgottenKeyIds().has(sk.keyId) || replacedIds(sk).length) return false;
    for (const id of this.keychainCandidateIds()) {
      if (id === kcId) continue;
      let v: string | null = null;
      v = read(id);
      if (!v || tried.has(v)) continue;
      tried.add(v);
      const dek = await opens(sk, v);
      if (dek) { dek.fill(0); return true; }
    }
    return false;
  }

  /** 0.618.0 (split out of savedRecoveryKey): the folder's current key file and
   *  every keychain value that could be its recovery key, unchecked. Null when
   *  `f` isn't a secure folder with a key file here. */
  private recoveryKeyCandidates(f: string): { sk: StashKey; candidates: string[] } | null {
    if (!this.isSecureFolderKey(f)) return null;
    const entry = this.folderKeyEntry(f);
    const owner = entry?.folderPath;
    const loaded = owner ? this.folderKeyFiles.get(owner) : null;
    if (!entry || !loaded) return null;
    // 0.639.0: a key locked with the person's own password alone has no
    // recovery key to find (a 0.637/0.638 conversion put the password in the
    // `-rk` entry, where it would be "found" as one).
    if (ownPasswordOnly(loaded, this.ownPasswordKeyIds())) return null;
    // 0.639.0: with a password of the person's own next to the recovery key,
    // a candidate counts only if it opens the RECOVERY KEY's slot: the `-rk`
    // entry can still hold a converted folder's password (above), which
    // opens the password's slot.
    const sk: StashKey = hasOwnPassword(loaded) ? { ...loaded, slots: loaded.slots.filter((s) => !!s && s.recoveryKey === true) } : loaded;
    return { sk, candidates: this.savedRecoveryKeyStrings(entry, sk.keyId) };
  }

  /** 0.639.0 (blind review rounds 2-3): before replacing a "password alone"
   *  key's one slot (Change password) or reading it as a password (Make a
   *  recovery key): the converted list syncs and could be planted on a folder
   *  created secure. Unless this device has itself seen a password open this
   *  key (passwordSeenKeyIds), a recovery key saved here that opens it proves
   *  the slot is a GENERATED key; throws then (nothing changed). */
  private async refuseIfGeneratedKey(entry: FolderKeyEntry, sk: StashKey): Promise<void> {
    if (this.passwordSeenKeyIds().has(sk.keyId)) return;
    // Round 36: strict, as Make's own checks (rounds 34-35): a keychain read
    // or an Argon2id run that couldn't happen is "couldn't check" (refused,
    // nothing changed), not "no saved recovery key opens it".
    for (const cand of this.savedRecoveryKeyStrings(entry, sk.keyId, true)) {
      const opened = await this.folderKeystore.unlockStrict(sk, cand);
      if (opened) {
        opened.fill(0);
        throw new Error("This folder's key opens with a recovery key saved on this device, so it isn't locked with a password alone. Nothing was changed.");
      }
    }
  }

  /** 0.639.0 (split out of recoveryKeyCandidates): every value saved on this
   *  device that could be the recovery key of the key `keyId` (whose index
   *  entry is `entry`), in canonical recovery-key form only, unchecked. */
  private savedRecoveryKeyStrings(entry: FolderKeyEntry, keyId: string, strict = false): string[] {
    const kcId = this.folderKcIdFor(entry);
    // Round 36: `strict` = a read that throws is KEY_CHECK_FAILED, not "nothing".
    // Round 45: a one-off failure is retried; strict still refuses when it
    // fails twice (the planted-entry check must not miss a saved recovery key).
    const read = (id: string): string | null => {
      const store = this.secretStore();
      if (!store) return null;
      try { return store.getSecret(id) || null; }
      catch {
        if (!strict) return null;
        try { return store.getSecret(id) || null; } catch { throw new Error(KEY_CHECK_FAILED); }
      }
    };
    // The `-rk` entry first; then the unlock entry, if what it holds is a
    // recovery key (it is until the user sets their own password in step 7).
    const candidates: string[] = [];
    const rk = read(recoveryKeychainId(kcId));
    // 0.639.0 (blind review): only a recovery key in its canonical form, as
    // for the other entries: the `-rk` entry can hold a converted folder's
    // password (0.637/0.638), which hasSavedRecoveryKey (no Argon2id check)
    // would otherwise count as a saved recovery key.
    if (rk && normalizeRecoveryKey(rk) === rk) candidates.push(rk);
    const pw = read(kcId);
    if (pw && normalizeRecoveryKey(pw) === pw) candidates.push(pw);
    // The keychain name includes the folder's path, so after a rename the key
    // sits under the old name. Every `-rk` id this device wrote for THIS key
    // (same key-id suffix) is a candidate too; each is checked below.
    const ss = this.secretStore();
    const suffix = `-${keyId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6)}-rk`;
    if (ss) {
      for (const id of this.keychainCandidateIds()) {
        if (!id.endsWith(suffix)) continue;
        const v = read(id);
        if (v && normalizeRecoveryKey(v) === v) candidates.push(v);
      }
    }
    return [...new Set(candidates)];
  }

  /** 0.618.0: called after a secure folder is unlocked with a TYPED recovery
   *  key (unlockFolder's callers are the password prompts; the keychain path
   *  is tryAutoUnlockFolder, which never calls this). Typing the key proves it
   *  was saved somewhere, so the plugin stops the "save your recovery key"
   *  reminder (step-3 Q4-A). Gets the key-owning folder. */
  onRecoveryKeyTyped: ((folder: string) => void) | null = null;

  /** Unlock a folder's own key with `password`. False on wrong password / no entry. */
  /** `saved` (0.634.1): the person's answer in the unlock window when this
   *  device already had something saved for the folder: "replace" saves what
   *  was typed (as before), "keep" and "forget" leave the keychain alone here
   *  (forgetting is the caller's next step, forgetFolderSecrets, so it runs
   *  only after a successful unlock). Absent: the old rule, save when
   *  `remember` or when something is already saved under the unlock id. */
  async unlockFolder(folder: string, password: string, remember = false, saved?: "replace" | "keep" | "forget"): Promise<boolean> {
    this.unlockRefusals.delete(this.owningFolder(folder) ?? this.cleanFolder(folder));
    const f = this.cleanFolder(folder);
    await this.loadCurrentKeyFor(f);
    const ok = await this.unlockWithLoadedKey(f, password, remember, saved);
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
    await this.bringBackReplacingKey(f);
  }

  /** unlockFolder's password check, against whatever key the index holds now.
   *  Callers re-read the key first (loadCurrentKeyFor), once per attempt series. */
  private async unlockWithLoadedKey(f: string, password: string, remember: boolean, saved?: "replace" | "keep" | "forget"): Promise<boolean> {
    // 0.617.0: a recovery key may be typed lowercase, with spaces or without
    // dashes; its canonical form is what locked the key. Only an input that
    // normalizes to a VALID recovery key (length + check characters) gets the
    // canonical try, so a password the user chose is never altered: the input
    // as typed is always tried too. Canonical first: a key-shaped input is
    // almost certainly a recovery key, and each try costs an Argon2id run.
    const canonical = normalizeRecoveryKey(password);
    const tries = canonical && canonical !== password ? [canonical, password] : [password];
    for (const pw of tries) if (await this.unlockWithLoadedKeyOnce(f, pw, remember, saved)) return true;
    return false;
  }

  private async unlockWithLoadedKeyOnce(f: string, password: string, remember: boolean, saved?: "replace" | "keep" | "forget", lookAgain = true): Promise<boolean> {
    const entry = this.folderKeyEntry(f);
    if (!entry) return false;
    // Confirming round 3 (g): the key file these slots come from (read in the
    // same step as `entry`), for catchUpHidden once one of them opens.
    const fileThen = this.folderKeyFiles.get(this.cleanFolder(entry.folderPath));
    if (this.rejectedKeys.has(entry.keyId)) return false;   // 0.635.0: a refused key file is never opened here
    // 0.635.0 (review round 2): nor a key this device has seen replaced (a
    // deleted or planted visible copy can send the index back to it).
    if (this.retiredKeyIds().has(entry.keyId)) return false;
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
        // 0.635.0: the older keys this key carries (Replace key), opened
        // before anyone can ask for the session's key (getSecureKey hands
        // them out with it). Review round 3: a key that says it replaced
        // another must carry that key and prove it was made with it, or it
        // isn't opened at all: a key file's locks aren't tied to its id, so a
        // planted file can carry the real key's locks under a fake id and
        // open with the person's real password.
        const opened = await this.openRing(entry.folderPath, entry.keyId, dek);
        if (!opened.valid) {
          // 0.683.1: a file altered that way, with a good one known: that one.
          const back = lookAgain && fileThen && fileThen.keyId === entry.keyId ? (await this.putBackIfDoubted(entry.folderPath, fileThen, dek, "refused")).good : null;
          dek.fill(0);
          if (back) return await this.openPutBack(f, entry.folderPath, back, password, remember, saved);
          this.unlockRefusals.set(entry.folderPath, "invalid-replacement");
          return false;
        }
        // 0.683.0: an earlier key file put back, or one altered: the last one
        // confirmed here takes its place, and the same password is tried on it.
        let sure = true;
        if (fileThen && fileThen.keyId === entry.keyId) {
          const judged = await this.putBackIfDoubted(entry.folderPath, fileThen, dek, "opened"), good = judged.good;
          sure = judged.sure;
          if (sure) this.unsureLocks.delete(entry.folderPath);
          else {
            this.unsureLocks.set(entry.folderPath, { wrapped: slot.wrapped, generated: normalizeRecoveryKey(password) !== null });
            this.folderKeystore.markUnsure(fileThen);
          }
          if (good) {
            dek.fill(0);
            for (const k of opened.ring) k.dek.fill(0);
            return lookAgain && await this.openPutBack(f, entry.folderPath, good, password, remember, saved);
          }
        }
        this.folderSessionKeys.get(entry.folderPath)?.fill(0); // 0.615.0: don't leak a replaced session key
        this.folderSessionKeys.set(entry.folderPath, dek); // key the session by the OWNING folder
        this.folderSessionKeyIds.set(entry.folderPath, entry.keyId); // 0.615.0
        this.dropRing(entry.folderPath);
        if (opened.ring.length) this.folderSessionRings.set(entry.folderPath, opened.ring);
        this.onFolderKeyOpened?.(entry.folderPath);
        // 0.639.0: a secret that isn't a recovery key opened a key with one
        // slot, so that slot is a password (see passwordSeenKeyIds); one in
        // recovery-key form, a generated key (round 6: generatedSeenKeyIds).
        {
          const lk = this.folderKeyFiles.get(entry.folderPath);
          if (lk && lk.keyId === entry.keyId && Array.isArray(lk.slots) && lk.slots.length === 1) {
            if (normalizeRecoveryKey(password) === null) this.notePasswordSeen(entry.keyId);
            else this.noteGeneratedSeen(entry.keyId);
          }
        }
        const kcId = this.folderKcIdFor(entry);
        // 0.634.1: the person's answer wins when the window asked; before, an
        // unticked box was overruled by anything already saved here.
        if (saved ? saved === "replace" : (remember || this.isFolderRemembered(kcId))) {
          await this.rememberFolder(kcId, password);
          // 0.634.1: saved again here → lift "forgotten" (only if it landed:
          // rememberFolder swallows keychain errors; review round 2).
          if (this.rememberedFolderPassword(kcId) === password) this.setKeyForgotten(entry.keyId, false);
          // 0.617.0: a secure folder opened with its recovery key (second device,
          // reinstall) keeps it for "Show recovery key" too.
          const rkId = recoveryKeychainId(kcId);
          if (normalizeRecoveryKey(password) === password
            && this.secureMarkNames(entry.folderPath, this.loadedKeyFile(entry.folderPath, entry.keyId))
            && this.rememberedFolderPassword(rkId) !== password) {
            await this.rememberFolder(rkId, password);
          }
        }
        // 0.635.0: this key replaced older ones. Review round 2: they're
        // retired on this device (never opened here again), and what this
        // device saved for them is REMOVED (parked copies are still swept by
        // auto-unlock, so parking left the old password able to open things).
        await this.retireReplacedKeys(entry.folderPath, entry.keyId, opened.ring.map((k) => k.keyId));
        // Confirming round 3 (g), 0.648.12: the hidden `.stashkey` catches up
        // to the key file just opened (taken from the synced copy), so a later
        // repair of the copy never sends the older key back out.
        // 0.683.1: never with one whose signature is wrong: it isn't passed on.
        if (sure && fileThen && fileThen.keyId === entry.keyId) {
          this.folderKeystore.markOpened(fileThen);
          // 0.669.6: an older copy that came before this unlock was left then
          // (putLoadedBack needs an opened key); no other file may hold this one.
          // 0.675.0: first, since catchUpHidden only takes this key from the copy.
          await this.folderKeystore.putLoadedBack(entry.folderPath, fileThen, this.retiredKeyIds());
          try { await this.folderKeystore.catchUpHidden(entry.folderPath, fileThen); } catch { /* the next unlock tries again */ }
        }
        return true;
      } catch { /* try next slot */ }
    }
    // 0.683.0: no lock opened. Does it open the last file confirmed here, or the
    // other file on disk (0.683.1: the one with the higher number was loaded)?
    if (!lookAgain || !fileThen || fileThen.keyId !== entry.keyId) return false;
    const owner = entry.folderPath, { primary, copy } = await this.folderKeystore.readBoth(owner);
    const tried = new Set([JSON.stringify(fileThen.slots)]);
    for (const k of [this.knownKeys.any(owner), primary, copy]) {
      if (!k || tried.has(JSON.stringify(k.slots)) || this.retiredKeyIds().has(k.keyId) || this.rejectedKeys.has(k.keyId)) continue;
      tried.add(JSON.stringify(k.slots));
      const was = await this.folderKeystore.unlock(k, password);
      if (!was) continue;
      if (k.keyId !== fileThen.keyId) {
        // 0.683.2: in an ordinary folder, one that says it replaced this key
        // without proving it is false (ordinary keys are never replaced).
        let fake = false;
        try {
          fake = supersedes(fileThen, k) && !this.secureMarkNames(owner, k) && await checkKeyFile(k, await keySigner(was)) !== "bad"
            && (directlyReplaced(fileThen) !== k.keyId || await checkReplaceProof(fileThen, was) !== "ok");
        } finally { was.fill(0); }
        if (fake) {
          await this.folderKeystore.putConfirmedBack(owner, k, fileThen);
          return await this.openPutBack(f, owner, k, password, remember, saved);
        }
        // Else a new key made elsewhere and an altered file look the same from
        // here, so nothing is written over it.
        this.unlockRefusals.set(owner, "other-key"); return false;
      }
      let good: StashKey | null;
      try { good = (await this.putBackIfDoubted(owner, fileThen, was, "base")).good; } finally { was.fill(0); }
      if (good) return await this.openPutBack(f, owner, good, password, remember, saved);
      this.unlockRefusals.set(owner, "changed-elsewhere");
      return false;
    }
    return false;
  }

  /** 0.683.0: `good`, a confirmed key file, was put back for `owner`: open that. */
  private async openPutBack(f: string, owner: string, good: StashKey, password: string, remember: boolean, saved?: "replace" | "keep" | "forget"): Promise<boolean> {
    this.rememberKeyFolder(owner, good);
    const ok = await this.unlockWithLoadedKeyOnce(f, password, remember, saved, false);
    if (!ok) this.unlockRefusals.set(owner, "put-back");
    return ok;
  }

  /** 0.635.0: open the older keys `owner`'s key `keyId` carries
   *  (`previousKeys`, Replace key) with its `dek` (a copy is used; the caller
   *  owns the returned keys). `valid` (review round 3): false for a key that
   *  says it replaced another but doesn't carry that key, or whose proof
   *  doesn't check with it: Replace key always makes both, so such a file
   *  wasn't made by it. A carried key that doesn't open is left out of a valid
   *  ring (its notes then show as "sealed with a different key"); the count is
   *  logged, never a key id. */
  private async openRing(owner: string, keyId: string, dek: Uint8Array): Promise<{ ring: RingKey[]; valid: boolean }> {
    const sk = this.folderKeyFiles.get(owner);
    if (!sk || sk.keyId !== keyId) return { ring: [], valid: true };
    const replacing = replacedIds(sk).length > 0;
    if (!previousKeysOf(sk).length) return { ring: [], valid: !replacing };
    const copy = dek.slice();
    let r: { keys: RingKey[]; failed: string[] };
    try { r = await unwrapPreviousKeys(sk, copy); } finally { copy.fill(0); }
    if (replacing) {
      const direct = r.keys.find((k) => k.keyId === directlyReplaced(sk));
      const ok = !!direct && (await checkReplaceProof(sk, direct.dek)) === "ok";
      if (!ok) { for (const k of r.keys) k.dek.fill(0); return { ring: [], valid: false }; }
    }
    if (r.failed.length) console.warn(`[Stashpad] ${r.failed.length} older key(s) in ${owner}'s key file couldn't be opened.`);
    return { ring: r.keys, valid: true };
  }

  /** 0.635.0 (review round 3): why the last unlockFolder said no, when it
   *  wasn't a wrong password ("invalid-replacement": the password opened a
   *  key file that claims to replace the folder's key without carrying it).
   *  Read once (takeUnlockRefusal). */
  /** Review round 4: per key-owning folder (a quiet auto-unlock of another
   *  folder mustn't change what a typed password's window says). */
  private unlockRefusals = new Map<string, UnlockRefusal>();
  takeUnlockRefusal(folder: string): UnlockRefusal | null {
    const owner = this.owningFolder(folder) ?? this.cleanFolder(folder);
    const r = this.unlockRefusals.get(owner) ?? null;
    this.unlockRefusals.delete(owner);
    return r;
  }

  /** 0.635.0 (review round 2): device-local record (local storage, key ids
   *  only) of keys this device has seen replaced: every key in the line of a
   *  replacing key it has opened, and every key it replaced itself. A retired
   *  key is never unlocked here again, automatically or typed: a deleted,
   *  damaged or planted visible copy can send the index back to it (0.633.0's
   *  rules take a step back when the copy is gone or readable), and opening
   *  it would seal new notes with a key that may have leaked. Only added after
   *  a successful unlock of the replacing key (adding on mere adoption would
   *  let a planted file retire the real key). */
  private static readonly RETIRED_KEYS = "stashpad-retired-keys";
  /** Review round 3: also held in memory, so a failed save still holds for
   *  this run. */
  private retiredThisRun = new Set<string>();
  private retiredKeyIds(): Set<string> {
    let stored: string[] = [];
    try {
      const v = this.app.loadLocalStorage(EncryptionService.RETIRED_KEYS) as unknown;
      stored = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 64) : [];
    } catch { stored = []; }
    return new Set([...stored, ...this.retiredThisRun]);
  }
  /** 0.635.0: `folder`'s key file is a key this device has seen replaced
   *  (the unlock window says so instead of asking for a password). */
  isRetiredFolderKey(folder: string): boolean {
    const id = this.folderKeyEntry(folder)?.keyId;
    return !!id && this.retiredKeyIds().has(id);
  }

  /** 0.635.0: retire every key that `owner`'s key `keyId` replaced, and
   *  remove this device's saved values for them (unlock entry, recovery-key
   *  entry and their backup copies, under any folder name: folderSecretIdBelongs).
   *  Removed, not parked: auto-unlock sweeps parked copies too (0.136.0), so a
   *  parked old password could still open a key file locked with it. Never a
   *  value of the current key (its keychain characters differ:
   *  pickReplacementKeyId). Best-effort; the retire record is written first. */
  private async retireReplacedKeys(owner: string, keyId: string, verified: readonly string[]): Promise<void> {
    const sk = this.folderKeyFiles.get(owner);
    if (!sk || sk.keyId !== keyId) return;
    // Review round 3: only keys this key really carries (opened from its
    // proven ring): a `replaces` line alone could name any key, another
    // folder's included.
    const carried = new Set(verified);
    const line = replacedIds(sk).filter((id) => carried.has(id));
    if (!line.length) return;
    const retired = this.retiredKeyIds();
    let grew = false;
    for (const id of line) {
      if (id === keyId) continue;
      this.retiredThisRun.add(id);
      if (!retired.has(id)) { retired.add(id); grew = true; }
    }
    if (grew) {
      // Newest last, capped: one entry per replaced key on this device.
      const keep = [...retired].slice(-500);
      try { this.app.saveLocalStorage(EncryptionService.RETIRED_KEYS, keep); } catch { /* per-device; the unlock checks still hold this run */ }
    }
    const ss = this.secretStore();
    if (!ss) return;
    const current = this.keychainIdForKey(owner, sk);
    const keep = new Set([current, recoveryKeychainId(current)]);
    const secure = this.secureMarkNames(owner, sk);
    const vault = this.vaultTagValue();
    for (const id of line) {
      if (keychainKey6(id) === keychainKey6(keyId)) continue;   // never the current key's names
      // A replaced key was a secure key too when the current one is (Replace
      // key exists only for secure folders): the vault-scoped name.
      const base = secure ? folderKeychainId(owner, id, vault) : this.folderKcId(owner, id);
      // 0.639.0 (review round 19): a converted folder's replaced key can also
      // have its password under the lockable-style name it had before
      // conversion (exact name and its backups only).
      // Round 20: among this vault's known ids only (a copied vault sharing
      // the phone's keychain has the same name).
      const lockKc = secure ? this.folderKcId(owner, id) : null;
      const ids = new Set([...this.keychainCandidateIds(), base, recoveryKeychainId(base)]);
      for (const kc of ids) {
        if (keep.has(kc)) continue;
        if (!folderSecretIdBelongs(kc, base, { secure, recoveryKey: secure }) && !(lockKc && isLockableIdOrBackup(kc, lockKc))) continue;
        if (!this.isFolderRemembered(kc)) continue;
        try { if (ss.removeSecret) await ss.removeSecret(kc); else await ss.setSecret(kc, ""); } catch { /* best-effort */ }
      }
    }
  }

  /** Try the folder password saved in this device's keychain (no prompt). */
  async tryAutoUnlockFolder(folder: string): Promise<boolean> {
    let entry = this.folderKeyEntry(folder);
    if (!entry || this.isFolderUnlocked(folder)) return this.isFolderUnlocked(folder);
    const f = this.cleanFolder(folder);
    const ss = this.secretStore();
    // 0.615.1: re-read the key from disk before the first password is tried
    // (and not at all when there's nothing saved to try).
    if (!this.rememberedFolderPassword(this.folderKcIdFor(entry)) && (!ss || !this.keychainCandidateIds().length)) return false;
    // 0.635.0: re-read it BEFORE choosing what to try: a key that replaced
    // another gets only what was saved for itself (below), and the key on disk
    // now is the one that decides.
    await this.loadCurrentKeyFor(f);
    entry = this.folderKeyEntry(f);
    if (!entry) return false;
    if (this.isFolderUnlocked(f)) return true;
    // Review round 2: a key this device has seen replaced is never opened
    // here, by any saved value (see retireReplacedKeys).
    if (this.retiredKeyIds().has(entry.keyId)) return false;
    const kcId = this.folderKcIdFor(entry);
    const attempt = (password: string): Promise<boolean> => this.unlockWithLoadedKey(f, password, false);
    // 0.635.0 (Replace key, 0.633.0's Known "key substitution"): a key file
    // that says it replaced another wins over the old one by its line alone,
    // and anyone who can write to the synced files can put one there. The
    // sweep below tries EVERY password saved on this device; one of them (an
    // old password, now leaked) could open a key file its maker locked with
    // it, and new notes would be sealed with a key they know. So a replacing
    // key gets only its own unlock entry and its own recovery-key entry, and
    // none at all when its keychain name is a replaced key's (Replace key
    // never makes such an id: pickReplacementKeyId; one that does was planted).
    const sk = this.folderKeyFiles.get(entry.folderPath);
    if (sk && sk.keyId === entry.keyId && replacedIds(sk).length) {
      if (this.rejectedKeys.has(sk.keyId)) return false;
      const mine = keychainKey6(sk.keyId);
      if (replacedIds(sk).some((id) => keychainKey6(id) === mine)) return false;
      const tried = new Set<string>();
      for (const id of [kcId, recoveryKeychainId(kcId)]) {
        const v = this.rememberedFolderPassword(id);
        if (!v || tried.has(v)) continue;
        tried.add(v);
        if (await attempt(v)) return true;
      }
      return false;
    }
    // Primary id first, then (0.136.0) cycle every other known candidate —
    // parked copies included. A hit from a non-primary id is promoted.
    const pw = this.rememberedFolderPassword(kcId);
    if (pw && await attempt(pw)) return true;
    // 0.634.1: forgotten on this device → no sweep (another folder's saved
    // copy of the same password would open it and save it back).
    if (this.forgottenKeyIds().has(entry.keyId)) return false;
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

  /** 0.662.0: before writing a key file made from `base` (locking a password
   *  takes a while): refuse when the one on disk isn't `base` any more. Another
   *  device's change written over was lost, with the same revision number. */
  private async refuseIfKeyFileChanged(owner: string, base: StashKey): Promise<void> {
    const now = await this.folderKeystore.read(owner);
    if (now ? JSON.stringify(now) === JSON.stringify(base) : await this.app.vault.adapter.exists(owner)) return;
    throw new Error(now
      ? "This folder's key file changed while the password was being set (probably from another device). Nothing was changed; try again."
      : "The folder moved while the password was being set. Nothing was changed; try again.");
  }

  /** 0.675.0: FolderKeystore.write for a change of `next`'s locks. It can throw
   *  with the new file in place (the read-back failed, and so did putting the old
   *  one back): then the hidden file, which it writes first, holds exactly these
   *  locks, the change was made, and that file is returned. Otherwise it throws. */
  private async writeKeyChecked(owner: string, next: StashKey, signer: KeySigner, what: OwnKeyChangeKind): Promise<StashKey> {
    try {
      const written = await this.folderKeystore.write(owner, next, signer);
      this.noteKeyWritten(owner, written, what);
      return written;
    }
    catch (e) {
      const disk = wroteNothing(e) ? null : await this.folderKeystore.readPrimary(owner);
      if (!disk || disk.keyId !== next.keyId || JSON.stringify(disk.slots) !== JSON.stringify(next.slots)) throw e;
      console.warn("[Stashpad] the key file holds the change, but writing it reported an error", e);
      // The copy (the file that syncs) comes after the hidden file, so it has none of it yet.
      await this.folderKeystore.bringCopyUpToDate(owner);
      this.noteKeyWritten(owner, disk, what);
      return disk;
    }
  }

  /** Cheap "Change password" for a folder: re-wrap the SAME DEK under a new
   *  passphrase (requires the folder unlocked). NOTHING is deleted — the old
   *  active slot is RETAINED and relabeled `[deprecated] …` (so it's an audit /
   *  recovery record), and the old keychain password is parked under a
   *  `-d-<slotId>` id rather than overwritten. The new slot becomes the only
   *  ACTIVE one, so the old password no longer unlocks via the normal path
   *  (`folderActiveSlots` skips deprecated). For true cryptographic invalidation
   *  (re-encrypt under a fresh DEK), remove encryption and re-encrypt. */
  async changeFolderPassword(folder: string, newPassword: string, remember = false): Promise<{ copyCurrent: boolean; copyElsewhere: boolean }> {
    if (!newPassword) throw new Error("Password required.");
    const f = this.cleanFolder(folder);
    await this.refresh();
    const entry = this.folderKeyEntry(f);
    // 0.142.3: a `.stashkey` folder re-wraps standalone (no vault kf needed). The
    // legacy-keyfile branch below still guards on `this.kf`.
    if (!entry) throw new Error("This folder has no key.");
    // 0.617.0: a secure folder's primary slot IS its recovery key, and
    // changePassword replaces the primary slot, so this would silently make the
    // saved recovery key useless. 0.634.0: setSecureFolderPassword does it
    // safely (the key moves into the recovery slot first); this stays refused.
    if (this.isSecureFolderKey(f)) throw new Error("This is a secure folder: set or change its password in Settings → Encryption, with the folder selected, instead.");
    const owner = entry.folderPath; // inheritance: operate on the key-owning folder
    if (!this.sessionKey(owner)) throw new Error("Unlock this folder first.");
    // keyfile-removal: a `.stashkey`-backed folder re-wraps the primary slot in
    // place (recovery slot preserved) — no deprecated-slot retention, no keyfile.
    const skNow = await this.freshKeyFor(owner, "password");   // 0.615.0: fresh from disk
    // 0.662.0: a COPY (as setSecureFolderPassword), taken with no await before
    // its use: a lock or a rename zeroes the session's own array, and wrapping
    // that would lock an all-zero key under the new password.
    const dek = this.sessionKey(owner)?.slice() ?? null;   // 0.615.0: never a session from a replaced key
    if (!dek) throw new Error("Unlock this folder first.");
    if (skNow) {
      const signer = keySigner(dek);
      const next = await this.folderKeystore.changePassword(skNow, dek, newPassword).finally(() => dek.fill(0));
      await this.refuseIfKeyFileChanged(owner, skNow);
      this.rememberKeyFolder(owner, await this.writeKeyChecked(owner, next, await signer, "password"));
      // 0.639.0 (review round 26): a new password is the latest observation
      // of a one-slot key (seen lists keep the latest; see notePasswordSeen).
      this.noteSlotSecret(next, newPassword);
      const kcId2 = this.keychainIdForKey(owner, next);   // 0.617.0: secure-aware
      if (remember || this.isFolderRemembered(kcId2)) {
        await this.rememberFolder(kcId2, newPassword);
        if (this.rememberedFolderPassword(kcId2) === newPassword) this.setKeyForgotten(next.keyId, false);   // 0.634.1: saved again here
      }
      // Confirming round (g): as setSecureFolderPassword, the synced copy is
      // checked (and tried once more), and the caller says so if it's behind.
      const copy = await this.folderKeystore.bringCopyUpToDate(owner);
      return { copyCurrent: copy === "current", copyElsewhere: copy === "elsewhere" };
    }
    if (!this.kf) { dek.fill(0); throw new Error("This folder has no key."); }
    // Retain the OLD keychain password under a deprecated id (never delete) so an
    // old export emailed months ago can still be looked up / decrypted.
    const prevActive = entry.passwordSlots.filter((s) => !s.label.startsWith("[deprecated]"));
    const kcId = this.folderKcIdFor(entry);
    const oldPw = this.rememberedFolderPassword(kcId);
    if (oldPw && prevActive[0]) {
      try { await this.parkThenSet(`${kcId}-d-${prevActive[0].id}`, oldPw); } catch { /* best-effort retention */ }
    }
    const wrapped = await encryptStash(dek, newPassword).finally(() => dek.fill(0));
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
    return { copyCurrent: true, copyElsewhere: false };  // the legacy keyfile has no per-folder copy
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
    const sk = await this.freshKeyFor(owner, "recovery password"); // 0.615.0: fresh from disk
    if (!sk) throw new Error("This folder's key predates recovery passwords — change its folder password once to upgrade it, then try again.");
    const dek = this.sessionKey(owner)?.slice() ?? null;   // 0.615.0: never a session from a replaced key; 0.662.0: a copy
    if (!dek) throw new Error("Unlock this folder first.");
    const signer = keySigner(dek);
    const next = await this.folderKeystore.setRecovery(sk, dek, recoveryPassword).finally(() => dek.fill(0));
    await this.refuseIfKeyFileChanged(owner, sk);
    this.rememberKeyFolder(owner, await this.writeKeyChecked(owner, next, await signer, "recovery password"));
  }

  /** Drop the folder's recovery slot (keeps only the primary password). Needs the
   *  folder unlocked since 0.683.0: the key file is signed with its key. */
  async removeFolderRecoveryPassword(folder: string): Promise<void> {
    await this.refresh();
    const f = this.cleanFolder(folder);
    // 0.617.1: same reason as setFolderRecoveryPassword. After step 7 the
    // recovery slot of a secure folder holds its recovery key.
    if (this.isSecureFolderKey(f)) throw new Error("Secure folders use their recovery key instead of a recovery password.");
    const entry = this.folderKeyEntry(f);
    if (!entry) return;
    const owner = entry.folderPath;
    const sk = await this.freshKeyFor(owner, "no recovery password");   // 0.615.0: fresh from disk
    if (!sk || !this.folderKeystore.hasRecovery(sk)) return;
    const dek = this.sessionKey(owner);
    if (!dek) throw new Error("Unlock this folder first.");
    const signer = await keySigner(dek);
    const next = this.folderKeystore.removeRecovery(sk);
    await this.refuseIfKeyFileChanged(owner, sk);      // 0.684.0: the backup can wait for an answer
    this.rememberKeyFolder(owner, await this.writeKeyChecked(owner, next, signer, "no recovery password"));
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
  private keychainIdForKey(folderPath: string, sk: Pick<StashKey, "keyId"> & { replaces?: unknown }): string {
    const f = this.cleanFolder(folderPath);
    return this.secureMarkNames(f, sk)                   // 0.633.0: or a key it replaced
      ? folderKeychainId(f, sk.keyId, this.vaultTagValue())
      : this.folderKcId(f, sk.keyId);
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

  /** 0.634.1 (blind review): key ids whose saved values were forgotten on
   *  this device ("Forget it on this device"); their auto-unlock skips the
   *  sweep of other saved values. In this vault's local storage on this device
   *  (never synced: forgetting is per device). Key ids aren't secret: every
   *  key file carries its own. */
  private static readonly FORGOTTEN_KEYS = "stashpad-keychain-forgotten";
  /** 0.639.0 (review round 30): this run's latest mark per key, in memory too
   *  (as seenThisRun), so a failed local-storage write can't let auto-unlock's
   *  sweep run for a key this run marked. */
  private forgottenThisRun = new Map<string, boolean>();
  private storedForgottenKeyIds(): Set<string> {
    try {
      const v = this.app.loadLocalStorage(EncryptionService.FORGOTTEN_KEYS) as unknown;
      return new Set(Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
    } catch { return new Set(); }
  }
  private forgottenKeyIds(): Set<string> {
    const s = this.storedForgottenKeyIds();
    for (const [id, on] of this.forgottenThisRun) { if (on) s.add(id); else s.delete(id); }
    return s;
  }
  /** Returns whether local storage now holds the mark as asked (false: only
   *  this run has it). */
  private setKeyForgotten(keyId: string, on: boolean): boolean {
    this.forgottenThisRun.set(keyId, on);
    const s = this.storedForgottenKeyIds();
    if (on === s.has(keyId)) return true;
    if (on) s.add(keyId); else s.delete(keyId);
    try { this.app.saveLocalStorage(EncryptionService.FORGOTTEN_KEYS, [...s]); return true; }
    catch { return false; }
  }

  /** 0.634.1: the keychain ids holding THIS folder key's saved values on this
   *  device (folderSecretIdBelongs: its unlock entry, parked backups, legacy
   *  `-d-` copies; for a secure folder also the entry under an old folder name
   *  and, with `recoveryKey`, the saved recovery key). Only ids this device
   *  wrote are known (secretStorage can't list), plus the current two. */
  private folderSecretIds(f: string, recoveryKey: boolean): string[] {
    const entry = this.folderKeyEntry(f);
    if (!entry) return [];
    const kcId = this.folderKcIdFor(entry);
    const secure = this.isSecureFolderKey(f);
    // 0.639.0 (review round 18): a converted secure folder can still have its
    // password under the lockable-style name it had before (no vault tag) and
    // that name's backups: they're this key's too (Forget removes them).
    // Round 19: that exact name only (isLockableIdOrBackup), and only for a
    // folder known to have been converted: the old-name rule goes by the last
    // six characters and would also match another vault's entries.
    const converted = secure && (this.convertedKeyIds().has(entry.keyId) || this.passwordSeenKeyIds().has(entry.keyId));
    const lockKc = converted ? this.folderKcId(entry.folderPath, entry.keyId) : null;
    // Round 20: the old name only among this vault's known ids (not added
    // here): a copied vault sharing the phone's keychain has the same name.
    const ids = new Set([...this.keychainCandidateIds(), kcId, recoveryKeychainId(kcId)]);
    return [...ids].filter((id) => folderSecretIdBelongs(id, kcId, { secure, recoveryKey: secure && recoveryKey })
      || (!!lockKc && isLockableIdOrBackup(id, lockKc)));
  }

  /** 0.634.1: this device has something saved for `folder`'s key: its
   *  password (under any id it was ever saved under here) or, for a secure
   *  folder, its recovery key. Decides whether the unlock window asks
   *  "replace / keep / forget" instead of showing the Remember box. */
  hasSavedFolderSecret(folder: string): boolean {
    return this.folderSecretIds(this.cleanFolder(folder), true).some((id) => this.isFolderRemembered(id));
  }

  /** 0.634.1: "Forget it on this device". Removes this folder key's saved
   *  values from this device's keychain FOR REAL, backups included (user
   *  decision Q2-A, 2026-12-02): parking them, as everything else here does
   *  (0.135.1), would leave them where auto-unlock still tries them (0.136.0
   *  sweeps every known id), so a password that still works would keep opening
   *  the folder by itself. A secure folder's saved recovery key goes too
   *  (Q3-A); the caller refuses that while the "recovery key not saved yet"
   *  reminder is on. The key is marked forgotten on this device (no auto-
   *  unlock sweep for it until a password is saved here again). Copies
   *  outside this keychain (system backups, other devices, copies of the vault
   *  or of Obsidian's settings) are out of reach: the window says so. */
  async forgetFolderSecrets(folder: string): Promise<{ forgotten: number; failed: number }> {
    return this.forgetSecretPlan(this.folderSecretPlan(folder));
  }

  /** Confirming review 5: the key id and saved-secret names
   *  `forgetFolderSecrets` acts on, read from the index now (clear() asks
   *  before it removes anything). */
  private folderSecretPlan(folder: string): { keyId: string | null; ids: string[] } {
    const f = this.cleanFolder(folder);
    return { keyId: this.folderKeyEntry(f)?.keyId ?? null, ids: this.folderSecretIds(f, true) };
  }

  private async forgetSecretPlan(plan: { keyId: string | null; ids: string[] }): Promise<{ forgotten: number; failed: number }> {
    const ss = this.secretStore();
    if (!ss) return { forgotten: 0, failed: 0 };
    // Blind review: auto-unlock tries EVERY saved value on a key, so another
    // folder's entry holding the same password would open this one again and
    // save it back. Until something is saved for this key here again, its
    // auto-unlock tries only its own entry (gone now). Device-local.
    if (plan.keyId) this.setKeyForgotten(plan.keyId, true);
    // Review round 2: the known-ids list is NOT pruned. It lives in the
    // plugin's settings, which may sync, and another device may still hold a
    // working copy under one of these names; the names are only names, and
    // they hold nothing here any more.
    let forgotten = 0, failed = 0;
    for (const id of plan.ids) {
      if (!this.isFolderRemembered(id)) continue;
      try { if (ss.removeSecret) await ss.removeSecret(id); else await ss.setSecret(id, ""); } catch { /* checked below */ }
      if (this.isFolderRemembered(id)) failed++; else forgotten++;
    }
    return { forgotten, failed };
  }

  // (0.143.0: the vault-wide encryption surface — setup/unlock/changePassword/
  // verifyPassword/setSharedPassword/device identities/getSessionKey — is removed.
  // Encryption is strictly per-folder; all key ops live in the per-folder methods
  // above. `changeFolderPassword` handles password changes.)

  // ---- lifecycle ----
  /** Zero + drop every unlocked per-folder DEK (the explicit Lock command / unload). */
  lock(): void {
    this.onBeforeLock?.(null);
    for (const k of this.folderSessionKeys.values()) k.fill(0);
    this.folderSessionKeys.clear();
    this.folderSessionKeyIds.clear();                  // 0.615.0
    for (const owner of [...this.folderSessionRings.keys()]) this.dropRing(owner);   // 0.635.0
  }

  /** Lock a SINGLE folder's key (leave the vault key + other folders unlocked).
   *  Resolves to the OWNING folder so locking an inheriting subfolder drops the
   *  shared key. */
  lockFolder(folder: string): void {
    const owner = this.owningFolder(folder) ?? this.cleanFolder(folder);
    this.onBeforeLock?.(owner);
    const k = this.folderSessionKeys.get(owner);
    if (k) { k.fill(0); this.folderSessionKeys.delete(owner); }
    this.folderSessionKeyIds.delete(owner);            // 0.615.0
    this.dropRing(owner);                              // 0.635.0
    for (const m of this.followed) m.locked.add(owner);   // 0.675.1: no late key opens it again (followLate)
  }

  private cleanFolder(p: string): string { return (p || "").replace(/\/+$/, ""); }

  /** Remove ALL encryption from the vault (caller gates on "content already
   *  decrypted"): drop every unlocked key from memory and delete every folder's
   *  `.stashkey`. Any legacy central keyfile + `_keys/` backups are PARKED (not
   *  hard-deleted) into `_keys/removed-<stamp>/` so old wrapped keys stay
   *  recoverable by hand. (0.143.0: no vault DEK/keychain to wipe.) */
  /** Remove every key. `refuse` (fix review of round 2, pair d) is asked once
   *  the key index is complete, against the same index the removal then
   *  uses, with nothing awaited in between: a reason returned refuses, and
   *  nothing is changed. Only the folders indexed at that moment lose their
   *  key files (a key the walk publishes later is another device's new one
   *  and is left alone). Returns the refusal, or null once done. */
  async clear(refuse?: () => string | null): Promise<{ refused: string } | { kept: string[]; removed: number }> {
    // Key files arriving now (a sync) join the index only once its walk is
    // done: wait for it before asking, then take the folders it holds.
    await this.whenKeysReady();
    // Confirming review 7: bring each entry up to what's on disk first. A
    // local key write (recovery password, password change) remembers the key
    // as it was before write() raised its revision, so the files read as a
    // NEWER revision than the checked key and the folder was kept for no
    // reason. Confirming review 9: reloadFolderKey takes what's on disk by
    // its own rules (shouldReloadKey), as a re-walk just before the click
    // would; the safety check below then runs on that key.
    for (const f of [...this.folderKeyFiles.keys()]) await this.reloadFolderKey(f);
    const folders = [...this.folderKeyFiles.keys()];
    // Confirming review of round 2: and the key each held when `refuse` was
    // asked. Only that key's files are removed below; one that replaced it
    // since is kept (and stays in the index).
    const checkedKeys = new Map(folders.map((f) => [f, this.folderKeyFiles.get(f)]));
    // Confirming review 5: and the saved-secret names each folder's key has,
    // worked out now. A re-walk during the removal can drop a folder from the
    // live index, and asking it afterwards resolved a subfolder to its parent
    // (the parent's saved password was forgotten, the subfolder's kept).
    const secretPlans = new Map(folders.map((f) => [f, this.folderSecretPlan(f)]));
    const why = refuse?.() ?? null;
    if (why) return { refused: why };
    const keptFolders: string[] = [];
    let removedCount = 0;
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
      // Remove every per-folder `.stashkey` (meaningless once content is
      // decrypted): the folders taken above, before `refuse` was asked.
      // Review round 2 (pair d): and what this device saved for each key (its
      // password, its recovery key) in the system keychain, which the removal
      // says it deletes (below, for the folders whose key went). The secret
      // names come from the loaded index, not the files on disk, so this
      // still works after the files are gone. Best-effort, device-local.
      for (const folder of folders) {
        try {
          const ck = checkedKeys.get(folder);
          const kept = ck ? await this.folderKeystore.remove(folder, ck) : [];
          if (kept.length) { keptFolders.push(folder); console.warn("[Stashpad] remove encryption: kept a key file that changed since the check", kept); }
        } catch { /* best-effort */ }
      }
      const erased = folders.filter((f) => !keptFolders.includes(f));
      removedCount = erased.length;
      for (const folder of erased) this.knownKeys.forget(folder);
      // Confirming review 4: this device's saved password and recovery key
      // are forgotten only for the folders whose key went (a kept key still
      // opens with them). Still loaded: the index entries go below.
      // Confirming review 6: not a key a kept folder also holds (a folder
      // copied with its key file): the saved names go by key id, so forgetting
      // it here took the kept folder's saved password too.
      const keptKeyIds = new Set(keptFolders.map((f) => checkedKeys.get(f)?.keyId).filter((id): id is string => !!id));
      for (const folder of erased) {
        try { const plan = secretPlans.get(folder); if (plan && !(plan.keyId && keptKeyIds.has(plan.keyId))) await this.forgetSecretPlan(plan); } catch { /* best-effort */ }
      }
      // Confirming review 5: an index entry goes only while it still holds the
      // removed key (or none): a key that synced in for the folder after its
      // files went is a different key, and stays.
      const stillChecked = (f: string) => { const cur = this.folderKeyFiles.get(f), ck = checkedKeys.get(f); return !cur || (!!ck && isCheckedOrOlder(cur, ck)); };
      const dropped = erased.filter(stillChecked);
      this.indexEpoch++;                               // 0.294.0 (perf): see setupFolderKey
      // 0.487.0: clear the REGISTRY too, not just the live index. A bare
      // `folderKeyFiles.clear()` here would leave the persisted list naming folders
      // whose `.stashkey` we just deleted, and the next persist would write those
      // ghosts straight back. Fix review of round 2 (pair d): the folders whose
      // key files were removed, not a key that arrived meanwhile (its file is
      // still there, so it stays in the index).
      // Confirming review 12: never the whole registry while a folder was kept
      // (a re-walk during the removal that couldn't read the kept folder left
      // the index holding only removed ones, so "all of them" wiped the kept
      // folder's registry entry too); a kept folder stays registered.
      if (!keptFolders.length && dropped.length === this.folderKeyFiles.size && dropped.every((f) => this.folderKeyFiles.has(f))) this.forgetAllKeyFolders();
      else {
        for (const f of dropped) { this.folderKeyFiles.delete(f); this.registry().delete(f); }
        for (const f of keptFolders) this.registry().add(f);
        void this.persistKeyFolderRegistry();
      }
      // Confirming review 6: a kept folder's entry follows what's on disk now
      // (its old copy may have gone while the other file holds a newer key).
      // reloadFolderKey never throws and never steps back.
      // Confirming review 13: a kept folder a re-walk dropped meanwhile (it
      // couldn't read the busy file) goes back in with the key it had at the
      // check, then follows the disk by reloadFolderKey's own rules (which
      // only reloads entries the index holds).
      for (const f of keptFolders) {
        const ck = checkedKeys.get(f);
        if (ck && !this.folderKeyFiles.has(f)) this.rememberKeyFolder(f, ck);
        await this.reloadFolderKey(f);
      }
    } catch { /* best-effort */ }
    this.kf = null;
    return { kept: keptFolders, removed: removedCount };
  }

  /** Remove a SINGLE folder's `.stashkey` (called when that folder's encryption is
   *  removed and its content decrypted). Zeros + drops the session key too. */
  async removeFolderKeyFile(folder: string): Promise<void> {
    const f = this.cleanFolder(folder);
    for (const m of this.followed) m.gone.add(f);      // 0.675.1: nor does a late key come back (followLate)
    await this.folderKeystore.remove(f);
    this.knownKeys.forget(f);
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
    if (this.copyRecheckTimer !== null) { window.clearTimeout(this.copyRecheckTimer); this.copyRecheckTimer = null; }
    if (this.followTimer !== null) { window.clearTimeout(this.followTimer); this.followTimer = null; }
  }
}
