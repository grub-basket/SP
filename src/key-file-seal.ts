/** 0.683.0 (RL-7, RL-10): what a folder's key file says about itself, beyond its
 *  locks: a number that settles which of two is newer, the numbers it was built
 *  on, and a signature made with the folder's own key. Pure (Web Crypto only).
 *
 *  - `rev` is the writing device's clock in milliseconds, and always higher than
 *    the file it was made from. So a change always beats what it was built on,
 *    and of two changes made apart (devices offline) the later one wins, on
 *    every device. Before, it counted 1, 2, 3: two such changes got the same
 *    number, or the device that changed more often won.
 *  - `line`: the newest numbers it was built on. A device whose own change isn't
 *    in the line of the file that beat it knows that change was lost.
 *  - `sig`: HMAC under the folder's key, over all of it. Raising the number of an
 *    old file (to bring its password back) breaks it. Limit: someone who still
 *    has an old key file AND its password has the folder's key itself, and can
 *    make a signature; only Replace key shuts them out. */
import type { StashKey } from "./folder-keystore";

/** The folder's key, for signing only (can't be read back out of it). */
export type KeySigner = CryptoKey;

const enc = new TextEncoder();
const bs = (u: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(u) as Uint8Array<ArrayBuffer>;
const DEK_LEN = 32;
const LINE_MAX = 24;
/** Higher than any real number (the year 5138): read as no number at all. */
export const MAX_REV = 1e14;
const DAY = 24 * 60 * 60 * 1000;

/** Takes `dek`'s bytes at once: the caller may zero it right after the call. */
export function keySigner(dek: Uint8Array): Promise<KeySigner> {
  if (!(dek instanceof Uint8Array) || dek.length !== DEK_LEN) return Promise.reject(new Error("A folder key must be 32 bytes."));
  const copy = bs(dek);
  return crypto.subtle.importKey("raw", copy, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]).finally(() => copy.fill(0));
}

/** The numbers `sk` was built on, cleaned. */
export function lineOf(sk: { line?: unknown }): number[] {
  return Array.isArray(sk.line) ? (sk.line as unknown[]).filter((n): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0).slice(-LINE_MAX) : [];
}

/** The number for a change made `now` on top of files numbered `on`. */
export function nextRev(on: readonly number[], now: number): number {
  const top = Math.max(0, ...on);
  return Math.max(top + 1, Number.isFinite(now) && now > 0 && now < MAX_REV ? Math.floor(now) : 0);
}

/** The line for a change on top of `base`, numbered `rev`. */
export function nextLine(base: { line?: unknown }, rev: number): number[] {
  return [...lineOf(base).filter((n) => n !== rev), ...(rev > 0 ? [rev] : [])].slice(-LINE_MAX);
}

/** Folder path is left out: it's only a label, and the folder can be renamed. */
function message(sk: StashKey): Uint8Array<ArrayBuffer> {
  return bs(enc.encode("stashpad-key-file-v1\n" + JSON.stringify([
    sk.v, sk.keyId, sk.rev ?? null, sk.updatedAt ?? null, sk.createdAt ?? null, sk.line ?? null,
    sk.slots, sk.replaces ?? null, sk.previousKeys ?? null, sk.proof ?? null,
  ])));
}

export async function signKeyFile(sk: StashKey, signer: KeySigner): Promise<string> {
  let s = "";
  for (const b of new Uint8Array(await crypto.subtle.sign("HMAC", signer, message(sk)))) s += String.fromCharCode(b);
  return btoa(s);
}

/** Higher than any number from before 0.683.0 (those counted 1, 2, 3). */
const CLOCK_FROM = 1e11;

/** "none": it has no signature and looks like one made before 0.683.0. 0.683.3:
 *  one with a `line` or a clock number had a signature that was taken out: "bad".
 *  (With those taken out too, it can't be told from a file made before.) */
export async function checkKeyFile(sk: StashKey, signer: KeySigner): Promise<"ok" | "bad" | "none"> {
  if (sk.sig === undefined) return sk.line !== undefined || (sk.rev ?? 0) > CLOCK_FROM ? "bad" : "none";
  if (typeof sk.sig !== "string" || sk.sig.length > 100) return "bad";
  try { return (await crypto.subtle.verify("HMAC", signer, bs(Uint8Array.from(atob(sk.sig), (c) => c.charCodeAt(0))), message(sk))) ? "ok" : "bad"; }
  catch { return "bad"; }
}

/** The number of a file on disk, as far as it counts for the next one: a
 *  forged one mustn't push it out of reach. */
export function countedRev(rev: number, verdict: "ok" | "bad" | "none", now: number): number {
  return verdict === "ok" || (verdict === "none" && rev <= now + DAY) ? rev : 0;
}

/** A change made on this device, kept (device-local) until it's built on. */
export interface OwnKeyChange { keyId: string; rev: number; what: OwnKeyChangeKind }
export type OwnKeyChangeKind = "password" | "recovery key" | "recovery password" | "no recovery password";

/** What the losing device says. */
export function lostChangeWords(name: string, what: OwnKeyChangeKind): string {
  switch (what) {
    case "password": return `Your new password for “${name}” was replaced by one set on another device. Use that one from now on.`;
    case "recovery key": return `The recovery key you made here for “${name}” no longer works: the folder's password was changed on another device at about the same time. Make a new recovery key in Settings → Encryption.`;
    case "recovery password": return `The recovery password you set here for “${name}” no longer works: the folder's passwords were changed on another device at about the same time. Set it again in Settings → Encryption.`;
    case "no recovery password": return `The recovery password you removed from “${name}” works again: the folder's passwords were changed on another device at about the same time. Remove it again in Settings → Encryption.`;
  }
}

/** A key file that isn't believed. */
export type KeyDoubt = "put-back" | "unsure" | "older";
export function doubtedKeyWords(name: string, what: KeyDoubt): string {
  if (what === "older") return `“${name}” opened, but its key file is older than the one this device remembers for a folder with the same key that isn't there any more. If “${name}” is a duplicate of that folder, all is well. If it's that folder moved, an old key file came back with it, and an old password may open it: change its password again, and set its recovery password or recovery key again if it has one.`;
  return what === "put-back"
    ? `The key file of “${name}” was changed by something that didn't have the folder's key, so Stashpad put the last good one back. If you changed the password on a device with an older Stashpad, update it there and set the password again.`
    : `The key file of “${name}” doesn't match its signature. It opened, and this device has nothing to compare it with. If you changed the password on a device with an older Stashpad, update it there and set the password once more. The first change you make here keeps only the password you just used; any other password or recovery key for this folder stops working. If you didn't, someone who can change your synced files may have altered it: use “Replace key…” in Settings → Encryption.`;
}
