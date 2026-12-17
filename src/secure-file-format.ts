import { encryptWithKey, decryptWithKey } from "./stash-crypto";
// Types only: secure-note-format.ts imports this module (the header's `files`),
// so nothing is imported from it at run time.
import type { SecureFailure, SecureKey, SecureResult } from "./secure-note-format";

/** Same rules as secure-note-format.ts's isSecureNoteId / isSecureKeyId. */
const isSecureNoteId = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(s);
const isSecureKeyId = (s: unknown): s is string => typeof s === "string" && /^[\x21-\x7e]{1,64}$/.test(s);

/** 0.635.0 (Replace key): the key that opens a file sealed with `keyId`:
 *  `key` itself, or the matching entry of its read-only `previous` ring, or
 *  null. An entry that isn't a valid key (wrong id shape or length) is never
 *  used. Writes never go through this: they always seal with `key`. Shared
 *  with secure-note-format.ts (re-exported there). */
export function secureKeyFor(key: SecureKey, keyId: string): SecureKey | null {
  if (key.keyId === keyId) return key;
  for (const k of key.previous ?? []) {
    if (k && k.keyId === keyId && isSecureKeyId(k.keyId) && k.dek instanceof Uint8Array && k.dek.length === 32) return k;
  }
  return null;
}

/** 0.630.0 — secure folders step 6: the `.stashatt` file that holds ONE file
 *  attached to a note of a secure folder (a picture, a PDF, anything). Pure
 *  encode/decode, no vault access (secure-file-store.ts reads and writes).
 *  Design: docs/secure-folders-design.md §6 (attachments are encrypted files
 *  too, never in Obsidian's attachment folder) and §7 (100 MB cap).
 *
 *  Modelled on the `.stashsec` note file (secure-note-format.ts):
 *
 *    plain prefix P (authenticated, NOT secret)
 *      [0..7]  magic "STASHATT"
 *      [8]     format version = 1
 *      [9]     file id length (1..64), then the file id (ASCII, note-id rules)
 *      [..]    key id length (1..64), then the folder key's id
 *      [..]    saveId: 16 random bytes, new for every file written
 *    u32 length + sealed info: STASHENC v2 raw-key envelope of the info JSON
 *              { v, id, name, type, size, created }, padded with spaces to a
 *              multiple of 256 bytes
 *    u32 length + sealed data: STASHENC v2 raw-key envelope of the file's bytes
 *    end of file — nothing may follow
 *
 *  All integers big-endian. Each sealed part's GCM additional data is its own
 *  envelope header, then P, then a one-byte part tag ('I' info, 'D' data), so
 *  a part copied from another file (or swapped with the other part) fails to
 *  open, and editing P breaks both.
 *
 *  What's readable without the key: that this is a secure folder's file, its
 *  random id, which key sealed it, and the size of the data (not padded: a
 *  file's size shows roughly how big the attachment is, as a note's does).
 *  Never readable: the file's name, its type, which note it belongs to, any
 *  of its bytes. The file NAME on disk is `<random id>.stashatt`.
 *
 *  Attachments are written once and never rewritten: adding a file makes a
 *  new one, removing a file takes it away. So there is no `.bak` and no save
 *  queue here (unlike notes).
 *
 *  Reads never throw on file content: every problem comes back as a
 *  SecureFailure. */

export const SECURE_FILE_EXT = "stashatt";
export const SECURE_FILE_FORMAT_VERSION = 1;
/** Where a secure folder's files live: `<folder>/_attachments/<id>.stashatt`.
 *  The reserved name every Stashpad folder already uses for attachments, so
 *  folder discovery, the importer and nesting rules already leave it alone. */
export const SECURE_FILES_DIR = "_attachments";

const MAGIC = new Uint8Array([0x53, 0x54, 0x41, 0x53, 0x48, 0x41, 0x54, 0x54]); // "STASHATT"
const SAVE_ID_LEN = 16;
const MAX_ID_LEN = 64;

/** The cap on one attached file (design §7, decided 2026-11-20: 100 MB on
 *  every platform). Sealing needs the file and its sealed copy in memory at
 *  once, so this bounds the peak. */
export const SECURE_FILE_MAX_BYTES = 100 * 1024 * 1024;
/** The cap on the info part (padded). A file name is at most 255 characters. */
const MAX_INFO_BYTES = 64 * 1024;
const INFO_PAD = 256;
export const SECURE_FILE_MAX_NAME = 255;
const MAX_TYPE_LEN = 127;

// Mirrors secure-note-format.ts: a raw-key STASHENC v2 envelope is a 32-byte
// header (magic 8, version 1, kdf 1, params 4+4+1, saltLen 1 = 0, iv 12), the
// ciphertext, then the 16-byte GCM tag.
const ENV_MAGIC = new Uint8Array([0x53, 0x54, 0x41, 0x53, 0x48, 0x45, 0x4e, 0x43]); // "STASHENC"
const ENV_VERSION = 2;
const ENV_KDF_RAW = 3;
const ENV_HEADER_LEN = 32;
const ENV_TAG_LEN = 16;
const ENV_OVERHEAD = ENV_HEADER_LEN + ENV_TAG_LEN;

const MAX_PREFIX_BYTES = MAGIC.length + 1 + 1 + MAX_ID_LEN + 1 + MAX_ID_LEN + SAVE_ID_LEN;
/** Largest `.stashatt` a reader will even look at. */
export const SECURE_FILE_MAX_FILE_BYTES = MAX_PREFIX_BYTES
  + 4 + MAX_INFO_BYTES + ENV_OVERHEAD
  + 4 + SECURE_FILE_MAX_BYTES + ENV_OVERHEAD;

const PART_INFO = 0x49; // 'I'
const PART_DATA = 0x44; // 'D'

/** What a note's sealed header keeps about each of its files (so the list can
 *  show them without opening any file), and what the sealed info part holds. */
export interface SecureFileRef {
  /** The file's random id (`<id>.stashatt`). */
  id: string;
  /** The name it had when it was added (no folders, no control characters). */
  name: string;
  /** Its media type as the browser reported it ("" when unknown). */
  type: string;
  /** Its size in bytes. */
  size: number;
  /** 0.714.0, only in a note's header: this is a copy of a web picture the note shows
   *  (secure-web-pictures.ts). `url`: its address. `at`: since when it's the one shown.
   *  `got`: when it was downloaded, if that was earlier. Not checked when a header is
   *  read: one that's wrong only makes it an ordinary file. */
  web?: { url: string; at: string; got?: string };
}

export interface SecureFileInfo extends SecureFileRef {
  v: 1;
  /** When it was added (ISO time). */
  created: string;
}

export interface SecureFilePrefix {
  version: number;
  fileId: string;
  keyId: string;
  /** Hex of the 16 random bytes picked when the file was written. */
  saveId: string;
}

// ---- ids, names, paths ----

/** A fresh random file id: 32 lowercase hex characters (fits the note-id
 *  rules, so it can name a file anywhere a note id can). */
export function newSecureFileId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

export function isSecureFileId(s: unknown): s is string {
  return isSecureNoteId(s);
}

export function secureFileName(fileId: string): string {
  return `${fileId}.${SECURE_FILE_EXT}`;
}

/** True if the path's file name ends in `.stashatt` (any name). */
export function isSecureFilePath(path: string): boolean {
  return path.endsWith(`.${SECURE_FILE_EXT}`);
}

/** The file id a `.stashatt` path's name gives, or null when the name isn't
 *  `<valid id>.stashatt` (a sync conflict copy like `abc (1).stashatt`). */
export function secureFileIdFromPath(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const suffix = `.${SECURE_FILE_EXT}`;
  if (!name.endsWith(suffix)) return null;
  const id = name.slice(0, -suffix.length);
  return isSecureFileId(id) ? id : null;
}

const trimSlashes = (f: string): string => f.replace(/^\/+|\/+$/g, "");
const under = (folder: string, rest: string): string => (trimSlashes(folder) ? `${trimSlashes(folder)}/${rest}` : rest);

/** Where file `fileId` of `folder` lives while its note does. */
export function secureFilePath(folder: string, fileId: string): string {
  return under(folder, `${SECURE_FILES_DIR}/${secureFileName(fileId)}`);
}

/** Where it goes when its note is deleted, or it is taken off a note: the
 *  folder's trash (`<folder>/_trash/<id>.stashatt`), beside the deleted notes. */
export function secureFileTrashPath(folder: string, fileId: string, trashDir: string): string {
  return under(folder, `${trashDir}/${secureFileName(fileId)}`);
}

/** A file name as the person gave it, made safe to show and keep: the last
 *  path segment only, control characters and bidi overrides removed, at most
 *  255 characters (whole characters, never half an emoji). Empty becomes
 *  "file". It is only ever SHOWN (and sealed); never used as a path. */
export function cleanSecureFileName(name: unknown): string {
  let s = typeof name === "string" ? name : "";
  s = s.slice(Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\")) + 1);
  // Control characters out: C0, DEL, C1, and bidi / format controls (a name
  // could otherwise show reversed, or hide what it really ends in).
  s = Array.from(s).filter((ch) => {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x20 || (c >= 0x7f && c < 0xa0)) return false;
    if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0x200e || c === 0x200f || c === 0xfeff) return false;
    return true;
  }).join("").trim();
  const chars = Array.from(s);
  if (chars.length > SECURE_FILE_MAX_NAME) s = chars.slice(0, SECURE_FILE_MAX_NAME).join("");
  return s || "file";
}

/** A media type as reported, kept only when it looks like one ("" otherwise). */
export function cleanSecureFileType(type: unknown): string {
  const t = typeof type === "string" ? type.trim().toLowerCase() : "";
  return t.length <= MAX_TYPE_LEN && /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(t) ? t : "";
}

/** Null when `r` is a valid file reference, else what's wrong. */
export function validateSecureFileRef(r: unknown): string | null {
  if (!r || typeof r !== "object" || Array.isArray(r)) return "file entry is not an object";
  const x = r as Record<string, unknown>;
  if (!isSecureFileId(x.id)) return "file id is not valid";
  if (typeof x.name !== "string" || x.name === "" || Array.from(x.name).length > SECURE_FILE_MAX_NAME) return "file name is not valid";
  if (typeof x.type !== "string" || x.type.length > MAX_TYPE_LEN) return "file type is not valid";
  if (typeof x.size !== "number" || !Number.isInteger(x.size) || x.size < 0 || x.size > SECURE_FILE_MAX_BYTES) return "file size is not valid";
  return null;
}

/** Null when `v` is a valid list of file references (ids unique), else what's
 *  wrong. A note can hold at most 1000. */
export function validateSecureFileRefs(v: unknown): string | null {
  if (!Array.isArray(v)) return "files is not a list";
  if (v.length > 1000) return "too many files";
  const seen = new Set<string>();
  for (const r of v) {
    const bad = validateSecureFileRef(r);
    if (bad) return bad;
    const id = (r as SecureFileRef).id;
    if (seen.has(id)) return "a file appears twice";
    seen.add(id);
  }
  return null;
}

// ---- byte helpers ----

const enc = new TextEncoder();
const utf8Strict = () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function concat(...parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function u32(v: number): Uint8Array {
  return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
}
function toHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}
function startsWith(bytes: Uint8Array, magic: Uint8Array, at = 0): boolean {
  if (bytes.length < at + magic.length) return false;
  for (let i = 0; i < magic.length; i++) if (bytes[at + i] !== magic[i]) return false;
  return true;
}
function asciiOf(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return s;
}
function envelopeShapeOk(env: Uint8Array): boolean {
  return startsWith(env, ENV_MAGIC) && env[8] === ENV_VERSION && env[9] === ENV_KDF_RAW && env[19] === 0 && env.length >= ENV_OVERHEAD;
}

class Cursor {
  o = 0;
  constructor(private b: Uint8Array) {}
  u8(): number | null { return this.o + 1 <= this.b.length ? this.b[this.o++] : null; }
  u32(): number | null {
    if (this.o + 4 > this.b.length) return null;
    const b = this.b, o = this.o;
    this.o += 4;
    return (b[o] * 0x1000000) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  }
  /** A VIEW (no copy): a 100 MB file must not be copied just to be parsed. */
  take(n: number): Uint8Array | null {
    if (this.o + n > this.b.length) return null;
    const out = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  get rest(): number { return this.b.length - this.o; }
}

const fail = <T>(reason: SecureFailure, detail: string): SecureResult<T> => ({ ok: false, reason, detail });

function checkKey(key: SecureKey): void {
  if (!isSecureKeyId(key.keyId)) throw new Error("Secure file key id is not valid.");
  if (!(key.dek instanceof Uint8Array) || key.dek.length !== 32) throw new Error("Secure file key must be 32 bytes.");
}

function validateInfo(x: unknown): string | null {
  const bad = validateSecureFileRef(x);
  if (bad) return bad;
  const i = x as Record<string, unknown>;
  if (i.v !== 1) return "file info version is not 1";
  if (typeof i.created !== "string" || i.created === "") return "file info has no time";
  return null;
}

// ---- encode ----

/** Seal one file into `.stashatt` bytes. `info.size` must equal `data.length`.
 *  Throws on invalid input (a bad id or name, over the cap, a bad key): those
 *  are caller bugs. A fresh random save id every call. */
export async function encodeSecureFile(info: SecureFileInfo, data: Uint8Array, key: SecureKey): Promise<Uint8Array> {
  checkKey(key);
  const bad = validateInfo(info);
  if (bad) throw new Error(`Can't seal this file: ${bad}.`);
  if (!(data instanceof Uint8Array)) throw new Error("Can't seal this file: no bytes.");
  if (data.length > SECURE_FILE_MAX_BYTES) throw new Error(secureFileTooBigMessage());
  if (data.length !== info.size) throw new Error("Can't seal this file: its size doesn't match.");
  const json = enc.encode(JSON.stringify({ v: 1, id: info.id, name: info.name, type: info.type, size: info.size, created: info.created }));
  const padded = Math.max(INFO_PAD, Math.ceil(json.length / INFO_PAD) * INFO_PAD);
  if (padded > MAX_INFO_BYTES) throw new Error("Can't seal this file: its info is too large.");
  const infoPlain = new Uint8Array(padded).fill(0x20);
  infoPlain.set(json, 0);

  const saveId = crypto.getRandomValues(new Uint8Array(SAVE_ID_LEN));
  const p = concat(
    MAGIC, new Uint8Array([SECURE_FILE_FORMAT_VERSION]),
    new Uint8Array([info.id.length]), enc.encode(info.id),
    new Uint8Array([key.keyId.length]), enc.encode(key.keyId),
    saveId,
  );
  const infoEnv = await encryptWithKey(infoPlain, key.dek, concat(p, new Uint8Array([PART_INFO])));
  const dataEnv = await encryptWithKey(data, key.dek, concat(p, new Uint8Array([PART_DATA])));
  return concat(p, u32(infoEnv.length), infoEnv, u32(dataEnv.length), dataEnv);
}

/** The words for a file over the cap (design §7). */
export function secureFileTooBigMessage(): string {
  return `This file is too big for a secure folder (the limit is ${SECURE_FILE_MAX_BYTES / 1024 / 1024} MB). Keep it in a normal folder.`;
}

// ---- parse (no crypto) ----

interface ParsedSecureFile {
  prefix: SecureFilePrefix;
  prefixBytes: Uint8Array;
  infoEnvelope: Uint8Array;
  dataEnvelope: Uint8Array;
}

/** Split a `.stashatt` file and check every length and field, without
 *  decrypting. The parts are views into `bytes` (not copies). */
function parseSecureFileBytes(bytes: Uint8Array): SecureResult<ParsedSecureFile> {
  if (bytes.length > SECURE_FILE_MAX_FILE_BYTES) return fail("oversized", `file is ${bytes.length} bytes, over the limit`);
  if (bytes.length < MAGIC.length) {
    return startsWith(MAGIC, bytes) ? fail("truncated", "file ends inside the magic") : fail("not-stashsec", "not a secure file");
  }
  if (!startsWith(bytes, MAGIC)) return fail("not-stashsec", "not a secure file");
  const c = new Cursor(bytes);
  c.o = MAGIC.length;
  const version = c.u8();
  if (version === null) return fail("truncated", "file ends before the version");
  if (version !== SECURE_FILE_FORMAT_VERSION) return fail("unsupported-version", `format version ${version}`);
  const idLen = c.u8();
  if (idLen === null) return fail("truncated", "file ends before the file id");
  if (idLen < 1 || idLen > MAX_ID_LEN) return fail("malformed", "file id length is out of range");
  const idBytes = c.take(idLen);
  if (idBytes === null) return fail("truncated", "file ends inside the file id");
  const fileId = asciiOf(idBytes);
  if (!isSecureFileId(fileId)) return fail("malformed", "file id has characters it can't have");
  const keyLen = c.u8();
  if (keyLen === null) return fail("truncated", "file ends before the key id");
  if (keyLen < 1 || keyLen > MAX_ID_LEN) return fail("malformed", "key id length is out of range");
  const keyBytes = c.take(keyLen);
  if (keyBytes === null) return fail("truncated", "file ends inside the key id");
  const keyId = asciiOf(keyBytes);
  if (!isSecureKeyId(keyId)) return fail("malformed", "key id has characters it can't have");
  const saveId = c.take(SAVE_ID_LEN);
  if (saveId === null) return fail("truncated", "file ends inside the save id");
  const prefix: SecureFilePrefix = { version, fileId, keyId, saveId: toHex(saveId) };
  const prefixBytes = bytes.slice(0, c.o);

  const iLen = c.u32();
  if (iLen === null) return fail("truncated", "file ends before the sealed info");
  if (iLen > MAX_INFO_BYTES + ENV_OVERHEAD) return fail("oversized", "sealed info is over the limit");
  if (iLen < ENV_OVERHEAD) return fail("malformed", "sealed info is too short");
  const infoEnvelope = c.take(iLen);
  if (infoEnvelope === null) return fail("truncated", "file ends inside the sealed info");
  const dLen = c.u32();
  if (dLen === null) return fail("truncated", "file ends before the sealed data");
  if (dLen > SECURE_FILE_MAX_BYTES + ENV_OVERHEAD) return fail("oversized", "sealed data is over the limit");
  if (dLen < ENV_OVERHEAD) return fail("malformed", "sealed data is too short");
  const dataEnvelope = c.take(dLen);
  if (dataEnvelope === null) return fail("truncated", "file ends inside the sealed data");
  if (c.rest !== 0) return fail("malformed", `${c.rest} unexpected bytes after the sealed data`);
  if (!envelopeShapeOk(infoEnvelope) || !envelopeShapeOk(dataEnvelope)) return fail("malformed", "a sealed part isn't a raw-key envelope");
  const infoPlainLen = iLen - ENV_OVERHEAD;
  if (infoPlainLen === 0 || infoPlainLen % INFO_PAD !== 0) return fail("malformed", "sealed info isn't padded");
  return { ok: true, value: { prefix, prefixBytes, infoEnvelope, dataEnvelope } };
}

/** What the plain prefix says (no key needed). */
export function inspectSecureFile(bytes: Uint8Array): SecureResult<SecureFilePrefix> {
  const p = parseSecureFileBytes(bytes);
  return p.ok ? { ok: true, value: p.value.prefix } : p;
}

// ---- decode ----

export interface SecureFileDecodeOptions {
  /** The id the file's NAME gives (secureFileIdFromPath). When given and it
   *  differs from the id inside (null for a name that isn't `<id>.stashatt`),
   *  the result is "id-mismatch". Omit to skip. */
  expectedFileId?: string | null;
}

async function openPart(env: Uint8Array, key: SecureKey, prefixBytes: Uint8Array, tag: number): Promise<Uint8Array | null> {
  try {
    return await decryptWithKey(env, key.dek, concat(prefixBytes, new Uint8Array([tag])));
  } catch { return null; }
}

/** Open a whole file: its info and its bytes. Checks the name against the id
 *  inside, the key id, both parts, and that the bytes are as long as the info
 *  says. */
export async function decodeSecureFile(bytes: Uint8Array, key: SecureKey, opts: SecureFileDecodeOptions = {}):
  Promise<SecureResult<{ prefix: SecureFilePrefix; info: SecureFileInfo; data: Uint8Array }>> {
  checkKey(key);
  const parsed = parseSecureFileBytes(bytes);
  if (!parsed.ok) return parsed;
  const p = parsed.value;
  if (opts.expectedFileId !== undefined && opts.expectedFileId !== p.prefix.fileId) {
    return fail("id-mismatch", `file name says ${opts.expectedFileId ?? "(not a file name)"}, the file inside is ${p.prefix.fileId}`);
  }
  // 0.635.0: or one of the key's older keys (Replace key), read-only.
  const use = secureKeyFor(key, p.prefix.keyId);
  if (!use) return fail("other-key", `sealed with key ${p.prefix.keyId}`);
  const infoPlain = await openPart(p.infoEnvelope, use, p.prefixBytes, PART_INFO);
  if (!infoPlain) return fail("decrypt-failed", "the file's info won't open (damaged or changed)");
  let info: unknown;
  try { info = JSON.parse(utf8Strict().decode(infoPlain)); }
  catch { return fail("bad-header", "the file's info isn't valid JSON"); }
  const bad = validateInfo(info);
  if (bad) return fail("bad-header", bad);
  if ((info as SecureFileInfo).id !== p.prefix.fileId) return fail("bad-header", "the info's id differs from the file's id");
  const data = await openPart(p.dataEnvelope, use, p.prefixBytes, PART_DATA);
  if (!data) return fail("decrypt-failed", "the file's bytes won't open (damaged or changed)");
  if (data.length !== (info as SecureFileInfo).size) return fail("bad-body", "the file's bytes aren't the size its info says");
  return { ok: true, value: { prefix: p.prefix, info: info as SecureFileInfo, data } };
}
