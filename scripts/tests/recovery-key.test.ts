// Run via `node scripts/tests/run.mjs`.
// 0.617.0: secure folders step 2 — the generated recovery key and the keychain
// names (src/recovery-key.ts), plus a real Argon2id round trip: a folder key
// locked with the canonical key opens with every hand-typed variant once it is
// normalized, and a typo is rejected before any Argon2id run.
import {
  RECOVERY_ALPHABET, generateRecoveryKey, normalizeRecoveryKey, isCanonicalRecoveryKey,
  vaultTag, folderKeychainId, recoveryKeychainId,
} from "../../src/recovery-key";
import { encryptStash, decryptStash } from "../../src/stash-crypto";
import { generatePassphrase } from "../../src/passphrase";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const SHAPE = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){7}$/;
const SECRET_ID = /^[a-z0-9-]{1,64}$/;

// --- shape and randomness ----------------------------------------------------
eq(RECOVERY_ALPHABET.length, 32, "alphabet has 32 symbols");
for (const c of "ILOU") assert(!RECOVERY_ALPHABET.includes(c), `alphabet excludes ${c}`);
const seen = new Set<string>();
for (let i = 0; i < 1000; i++) {
  const k = generateRecoveryKey();
  assert(SHAPE.test(k), `generated key has the 8×4 Crockford shape: ${k}`);
  eq(k.length, 39, "39 characters with dashes");
  assert(isCanonicalRecoveryKey(k), "a generated key is canonical");
  eq(normalizeRecoveryKey(k), k, "normalizing a canonical key is a no-op");
  seen.add(k);
}
eq(seen.size, 1000, "1,000 generated keys are all different");

// Every symbol shows up in the data part (rough uniformity check: 30,000 draws,
// ~940 expected per symbol; a broken mask would leave some at 0).
const counts = new Map<string, number>();
for (const k of seen) for (const c of k.replace(/-/g, "").slice(0, 30)) counts.set(c, (counts.get(c) ?? 0) + 1);
eq(counts.size, 32, "every alphabet symbol appears");
for (const [c, n] of counts) assert(n > 700 && n < 1200, `symbol ${c} count ${n} is near 940`);

// --- normalizing hand-typed variants -------------------------------------------
const key = generateRecoveryKey();
const bare = key.replace(/-/g, "");
const variants = [
  key.toLowerCase(),
  bare,
  bare.toLowerCase(),
  key.replace(/-/g, " "),
  `  ${key}  `,
  key.replace(/-/g, "_"),
  bare.replace(/(.{8})/g, "$1 "),
  key.split("").join(" "),
];
for (const v of variants) eq(normalizeRecoveryKey(v), key, `variant normalizes: ${JSON.stringify(v)}`);

// Look-alike letters map to digits: build a key containing 0 and 1, type O / I / L.
let withDigits = "";
for (let i = 0; i < 200 && !withDigits; i++) {
  const k = generateRecoveryKey();
  if (/[01]/.test(k)) withDigits = k;
}
assert(!!withDigits, "found a key containing 0 or 1");
eq(normalizeRecoveryKey(withDigits.replace(/0/g, "O").replace(/1/g, "l")), withDigits, "O → 0 and l → 1");
eq(normalizeRecoveryKey(withDigits.replace(/1/g, "I")), withDigits, "I → 1");

// Rejections: wrong length, foreign character, every single-character typo.
eq(normalizeRecoveryKey(""), null, "empty → null");
eq(normalizeRecoveryKey(key.slice(0, -1)), null, "one character short → null");
eq(normalizeRecoveryKey(`${key}X`), null, "one character long → null");
eq(normalizeRecoveryKey(key.replace(/^./, "U")), null, "U is not in the alphabet → null");
eq(normalizeRecoveryKey(key.replace(/^./, "!")), null, "punctuation → null");
eq(normalizeRecoveryKey(undefined as unknown as string), null, "non-string → null");
let caught = 0, total = 0;
for (let i = 0; i < 32; i++) {
  for (const sub of RECOVERY_ALPHABET) {
    if (sub === bare[i]) continue;
    total++;
    const typo = bare.slice(0, i) + sub + bare.slice(i + 1);
    if (normalizeRecoveryKey(typo) === null) caught++;
  }
}
// Every single-character typo is caught, not just most: the check is the low 10
// bits of FNV-1a, and each FNV-1a step maps the previous low 10 bits and the
// character's code (< 128) to the next low 10 bits one-to-one (xor, then a
// multiply by an odd number, mod 2^10). So changing one character always
// changes the check. (A typo in the 2 check characters fails the compare.)
eq(caught, total, `single-character typos caught: ${caught}/${total}`);
// Swapped neighbours (the other common typo) are NOT always caught: a swap
// keeps the same characters, and the check misses about 1 swap in 200
// (measured 2026-12-03: 0.50% of 600,820 swaps over 20,000 keys). Until 0.637.3
// this asserted "at most 1 miss in one random key", which failed in about 1 run
// in 100. Measure the rate over many keys instead: 2,000 keys give ~62,000
// swaps and ~310 expected misses, so the 1% bar sits ~17 standard deviations
// away and the test can't flake. Swaps that touch a check character are always
// caught (a check character moves), and so are counted with the rest.
let swapsCaught = 0, swaps = 0;
for (let k = 0; k < 2000; k++) {
  const b = generateRecoveryKey().replace(/-/g, "");
  for (let i = 0; i < 31; i++) {
    if (b[i] === b[i + 1]) continue;
    swaps++;
    const s = b.slice(0, i) + b[i + 1] + b[i] + b.slice(i + 2);
    if (normalizeRecoveryKey(s) === null) swapsCaught++;
  }
}
assert(swaps > 55_000, `enough swaps tried: ${swaps}`);
assert(swapsCaught / swaps > 0.99, `swapped neighbours caught: ${swapsCaught}/${swaps}`);

// A user-chosen generated PASSPHRASE is never mistaken for a recovery key (so
// unlock never tries an altered form of it).
for (let i = 0; i < 200; i++) eq(normalizeRecoveryKey(generatePassphrase(5)), null, "a passphrase isn't key-shaped");
{ // 0.711.0: one that happens to read as a recovery key (about 1 in 80,000) is drawn again.
  const real = crypto.getRandomValues.bind(crypto), queue: number[] = [];
  const draw = (numbers: number[], words: number): string => {
    queue.splice(0, queue.length, ...numbers);
    crypto.getRandomValues = ((b: Uint32Array) => { b[0] = queue.shift() ?? 0; return b; }) as typeof crypto.getRandomValues;
    try { return generatePassphrase(words); } finally { crypto.getRandomValues = real; }
  };
  const words: string[] = [];
  for (let i = 0; ; i++) { const w = draw([i], 1).split("-")[0]; if (w === words[0]) break; words.push(w); }
  const six = words.map((w, i) => i).filter((i) => words[i].length === 6 && !words[i].includes("u"));
  let found: number[] | null = null;
  for (let a = 0; a < six.length && !found; a++) for (let n = 0; n < 90 && !found; n++) {
    const pick = [six[a], six[0], six[1], six[2], six[3], n];
    if (normalizeRecoveryKey([...pick.slice(0, 5).map((i) => words[i]), 10 + n].join("-")) !== null) found = pick;
  }
  assert(found !== null, "(there is one that reads as a key)");
  const again = [0, 1, 2, 3, 4, 5];
  eq(draw([...found!, ...again], 5), [...again.slice(0, 5).map((i) => words[i]), 15].join("-"), "a passphrase that reads as a recovery key is drawn again");
}

// --- keychain ids ----------------------------------------------------------------
// Today's lockable folders: byte-identical to 0.616.0's folderKcId.
const legacy = (label: string, keyId: string) => {
  const base = (label || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (`sp-${base}`.slice(0, 44) + `-${keyId.slice(0, 6)}`).replace(/-+/g, "-");
};
eq(folderKeychainId("20260620-1430 - Beta - SC", "ab12cd34"), "sp-20260620-1430-beta-sc-ab12cd", "legacy id unchanged (documented example)");
const labels = ["Projects/Work", "", "a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/x/y/z/aa/bb/cc", "Ünïcödé — notes", "---", "Test Folder"];
for (const l of labels) eq(folderKeychainId(l, "k9xq2mab"), legacy(l, "k9xq2mab"), `legacy id unchanged for ${JSON.stringify(l)}`);

const vt = vaultTag("4f1c9a0d2b7e6c33");
assert(/^[0-9a-z]{6}$/.test(vt), `vault tag is 6 lowercase alnum: ${vt}`);
eq(vaultTag("4f1c9a0d2b7e6c33"), vt, "vault tag is stable");
assert(vaultTag("other-vault") !== vt, "different vaults get different tags");
assert(/^[0-9a-z]{6}$/.test(vaultTag("")), "empty vault id still gives a tag");

for (const l of labels) {
  const id = folderKeychainId(l, "k9xq2mab", vt);
  assert(SECRET_ID.test(id), `secure id is a valid secret id: ${id}`);
  assert(id.length <= 47, `secure id ≤ 47 chars: ${id.length}`);
  assert(id.endsWith(`-${vt}-k9xq2m`), `secure id ends with vault + key: ${id}`);
  assert(id !== folderKeychainId(l, "k9xq2mab"), "secure id differs from the legacy id");
  const rk = recoveryKeychainId(id);
  assert(SECRET_ID.test(rk) && rk.length <= 50, `recovery id valid: ${rk}`);
  assert(rk.endsWith("-k9xq2m-rk"), "recovery id keeps the key suffix (the rename sweep relies on it)");
  // parkThenSet's `-r<stamp>` and the `-d-<slotId>` variant stay within 64.
  assert(`${rk}-r${Date.now().toString(36)}`.length <= 64, "parked recovery id fits");
  assert(`${id}-d-abcdefgh`.length <= 64, "deprecated-slot id fits");
}
assert(folderKeychainId("Notes", "k9xq2mab", vt) !== folderKeychainId("Notes", "k9xq2mab", vaultTag("other")),
  "same folder name in two vaults → two keychain entries");

// --- real Argon2id round trip -------------------------------------------------------
const dek = crypto.getRandomValues(new Uint8Array(32));
const wrapped = await encryptStash(dek, key);
for (const v of [key, key.toLowerCase(), bare, key.replace(/-/g, " ")]) {
  const canon = normalizeRecoveryKey(v);
  assert(canon !== null, "variant normalizes before unlock");
  const got = await decryptStash(wrapped.data, canon!);
  eq(Buffer.from(got).toString("hex"), Buffer.from(dek).toString("hex"), `folder key opens with ${JSON.stringify(v)}`);
}
// The non-canonical string itself does NOT open it: normalizing is what makes
// variants work (so unlock must normalize).
let rawFailed = false;
try { await decryptStash(wrapped.data, key.toLowerCase()); } catch { rawFailed = true; }
assert(rawFailed, "lowercase key without normalizing doesn't open the folder key");
