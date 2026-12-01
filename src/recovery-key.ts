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
