/** 0.617.0: secure folders, step 2. The generated recovery key, and the keychain
 *  names that secure folders use. Pure: no Obsidian imports, so it unit-tests.
 *
 *  A secure folder's password starts out as a GENERATED key (design §4): 30
 *  random Crockford base32 characters (150 bits) plus 2 check characters, shown
 *  as 8 groups of 4, e.g. `K7QM-2XWD-9RTB-…`. It locks the folder key exactly
 *  like a typed password does (the keystore's primary slot, Argon2id).
 *
 *  The CANONICAL form is that dashed, uppercase display form. It is the exact
 *  string used as the Argon2id password and saved in the keychain, so pasting
 *  the key as shown into any password box works with no special handling.
 *  `normalizeRecoveryKey` turns a hand-typed variant (lowercase, spaces, missing
 *  dashes, O for 0, I or L for 1) back into the canonical form.
 *
 *  Crockford base32 has no I, L, O or U, so no two characters look alike, and 32
 *  divides 256, so every character is equally likely. */

export const RECOVERY_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const RECOVERY_DATA_CHARS = 30;   // 150 bits of randomness
export const RECOVERY_CHECK_CHARS = 2;   // 10-bit typo check (not a security feature)
const TOTAL = RECOVERY_DATA_CHARS + RECOVERY_CHECK_CHARS;
const GROUP = 4;

/** FNV-1a, 32-bit. Only for the typo check and the vault tag: neither is secret. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function checkChars(data: string): string {
  const h = fnv1a(data) & 0x3ff;           // 10 bits → 2 characters
  return RECOVERY_ALPHABET[h >> 5] + RECOVERY_ALPHABET[h & 31];
}

function group(chars: string): string {
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += GROUP) out.push(chars.slice(i, i + GROUP));
  return out.join("-");
}

/** A fresh recovery key in canonical form. */
export function generateRecoveryKey(): string {
  const buf = new Uint8Array(RECOVERY_DATA_CHARS);
  crypto.getRandomValues(buf);
  let data = "";
  for (let i = 0; i < RECOVERY_DATA_CHARS; i++) data += RECOVERY_ALPHABET[buf[i] & 31];
  return group(data + checkChars(data));
}

/** The canonical form of a recovery key typed or pasted in any reasonable way,
 *  or null if `input` isn't one (wrong length, a character outside the alphabet,
 *  or a failed check). Never throws. */
export function normalizeRecoveryKey(input: string): string | null {
  if (typeof input !== "string") return null;
  const raw = input.toUpperCase().replace(/[\s\-_]+/g, "")
    .replace(/O/g, "0").replace(/[IL]/g, "1");
  if (raw.length !== TOTAL) return null;
  for (const c of raw) if (!RECOVERY_ALPHABET.includes(c)) return null;
  const data = raw.slice(0, RECOVERY_DATA_CHARS);
  if (raw.slice(RECOVERY_DATA_CHARS) !== checkChars(data)) return null;
  return group(raw);
}

/** True if `s` is already a recovery key in canonical form. */
export function isCanonicalRecoveryKey(s: string): boolean {
  return normalizeRecoveryKey(s) === s;
}

/** 0.634.0: the shortest password a person may set on a secure folder (user
 *  decision, 2026-12-01: 20). The folder's key file syncs to every device, so
 *  anyone who gets a copy can try passwords against it offline for as long as
 *  they like; the generated key it sits next to has about 150 bits. Counted in
 *  UTF-16 units, like the password window's counter. */
export const SECURE_PASSWORD_MIN = 20;

/** 0.634.0: why `pw` can't be a secure folder's own password, or null when it
 *  can. A password that reads as a recovery key is refused: the unlock path
 *  treats a key-shaped input as the recovery key (it saves it for "Show
 *  recovery key" and stops the save-your-key reminder), and "Show recovery
 *  key" would show the password. The messages name no part of the password. */
export function securePasswordProblem(pw: string): string | null {
  if (typeof pw !== "string" || pw.length < SECURE_PASSWORD_MIN) return `Use at least ${SECURE_PASSWORD_MIN} characters.`;
  if (pw.trim().length === 0) return "A password can't be only spaces.";
  // 0.639.0 (review round 16): no "the recovery key keeps working": the
  // windows that ask include a folder with no recovery key (Change password
  // on a converted folder) and Replace key (the old key stops working).
  if (normalizeRecoveryKey(pw) !== null) return "That's in the form of a recovery key, which can't be a password of your own. Choose a different password.";
  return null;
}

/** Six characters that tell this vault apart from others on the same device.
 *  Obsidian mobile's keychain is reportedly shared by every vault on the device
 *  (design §4), so secure folders put this in their keychain names. Built from
 *  `app.appId` (the vault's own id), falling back to the vault name. */
export function vaultTag(appIdOrName: string): string {
  return fnv1a(appIdOrName || "vault").toString(36).padStart(7, "0").slice(-6);
}

/** The keychain id for a folder key. Obsidian secret ids must match
 *  /^[a-z0-9-]{1,64}$/.
 *  - No `vault`: today's lockable folders. The output must stay byte-identical to
 *    0.616.0's `folderKcId` (unit test), or their saved passwords stop resolving.
 *  - With `vault` (a vaultTag): secure folders, `sp-<folder ≤30>-<vault>-<key6>`,
 *    at most 47 characters, which leaves room for `-rk`, parkThenSet's
 *    `-r<stamp>` and the `-d-<slotId>` suffix. */
export function folderKeychainId(label: string, keyId: string, vault?: string): string {
  const base = (label || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const key6 = (keyId || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6);
  if (vault === undefined) return (`sp-${base}`.slice(0, 44) + `-${keyId.slice(0, 6)}`).replace(/-+/g, "-");
  const v = vault.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6);
  return (`sp-${base}`.slice(0, 33) + `-${v}-${key6}`).replace(/-+/g, "-");
}

/** Where a secure folder keeps its recovery key in the keychain, next to the
 *  unlock password's id. Step 7 ("Set your own password") changes only the
 *  unlock id's value, so "Show recovery key" keeps reading this one. */
export function recoveryKeychainId(unlockId: string): string {
  return `${unlockId}-rk`;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 0.634.1: does keychain id `id` hold one of THIS folder key's saved values
 *  on this device ("Forget it on this device")? `kcId` is the folder's unlock
 *  id now. Counted:
 *  - the unlock entry `kcId`, its parked backups `kcId-r<stamp>` (parkThenSet:
 *    the stamp is base 36, never just "k") and legacy `kcId-d-<slot>` copies;
 *  - `secure`: the same for the key's unlock entry under any OLD folder name
 *    (a secure id ends `-<vault tag>-<key id 6>` and that ending survives a
 *    rename; the path part before it may be empty);
 *  - `recoveryKey` (secure only): `<base>-rk` and its parked backups.
 *  - ordinary folders: their entry under an old name too (`sp-…-<key6>`; a
 *    clash needs another key whose id starts with the same 6 characters).
 *  Pure. */
/** 0.639.0 (review round 19): `id` is EXACTLY a lockable-style keychain
 *  entry `lockKc` (`sp-<path>-<key6>`, no vault tag) or one of its backups:
 *  parked (`<lockKc>-r<stamp>`) or a legacy copy (`<lockKc>-d-<slot>`, parked
 *  or not). Unlike folderSecretIdBelongs' old-name rule (which goes by the
 *  last six characters and so also matches another vault's entries for the
 *  same key), only this exact name: for a converted folder's password saved
 *  while it was lockable. Pure. */
export function isLockableIdOrBackup(id: string, lockKc: string): boolean {
  if (typeof id !== "string" || !lockKc || !id.startsWith(lockKc)) return false;
  const rest = id.slice(lockKc.length);
  return rest === "" || /^-r[0-9a-z]{7,}$/.test(rest) || /^-d-[A-Za-z0-9]{8}(?:-r[0-9a-z]{7,})?$/.test(rest);
}

export function folderSecretIdBelongs(id: string, kcId: string, opts: { secure: boolean; recoveryKey: boolean }): boolean {
  if (typeof id !== "string" || !id || !kcId) return false;
  // The key's unlock entry under any of the folder's names. A secure id ends
  // `-<vault tag>-<key6>`; an ordinary one `-<key6>` (blind review: counting
  // only the current name let auto-unlock find the old-name copy after a
  // Forget). Legacy ids (not `sp-…`) have no name part: only themselves.
  const parts = kcId.split("-");
  let tailRe: RegExp | null = null;
  if (kcId.startsWith("sp-") && parts.length >= 3) {
    tailRe = opts.secure
      ? new RegExp(`^sp-(?:[a-z0-9-]*-)?${escapeRe(parts.slice(-2).join("-"))}$`)
      : new RegExp(`^sp-(?:[a-zA-Z0-9-]*-)?${escapeRe(parts[parts.length - 1])}$`);
  }
  const isBase = (b: string): boolean => b === kcId || (!!tailRe && tailRe.test(b));
  // Every way `id` could be one of the key's entries, tried in turn (review
  // round 2: one greedy reading missed `…-d-r2345678`, a legacy copy whose
  // slot id starts with "r").
  //  - the entry itself (checked first: a key id may start with "r");
  //  - a parked copy `<entry>-r<stamp>`: the stamp is Date.now() in base 36,
  //    8 characters for decades, so `{7,}` never takes a 6-character key id;
  //  - `<entry>-rk` (a secure folder's recovery key, when asked for) or a
  //    legacy `<entry>-d-<slot>` (slot ids are newId(8): exactly 8, so another
  //    folder's 6-character key id can't pass for one);
  //  - a parked copy of either.
  const readings = [id];
  const parked = id.match(/^(.*)-r[0-9a-z]{7,}$/);
  if (parked) readings.push(parked[1]);
  for (const s of readings) {
    if (isBase(s)) return true;
    let m: RegExpMatchArray | null;
    if ((m = s.match(/^(.*)-rk$/)) && isBase(m[1])) { if (opts.secure && opts.recoveryKey) return true; continue; }
    if ((m = s.match(/^(.*)-d-[0-9a-z]{8}$/)) && isBase(m[1])) return true;
  }
  return false;
}
