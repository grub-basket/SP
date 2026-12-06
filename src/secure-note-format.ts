import { encryptWithKey, decryptWithKey } from "./stash-crypto";
import { ROOT_ID } from "./types";
import { secureKeyFor, validateSecureFileRefs, type SecureFileRef } from "./secure-file-format";

/** 0.616.0 — secure folders, step 1: the `.stashsec` file that holds ONE note of
 *  a secure folder. Pure encode/decode (no vault access; secure-note-store.ts
 *  does the reading and writing). Design: docs/secure-folders-design.md §6.
 *
 *  A secure note is never written to disk as markdown. Each file is:
 *
 *    plain prefix P (authenticated, NOT secret)
 *      [0..7]  magic "STASHSEC"
 *      [8]     format version = 1
 *      [9]     noteId length (1..64), then the note id (ASCII)
 *      [..]    keyId length (1..64), then the folder key's id (printable ASCII)
 *      [..]    saveId: 16 random bytes, new on every save
 *      [..]    extension area: u16 length, then TLV entries
 *              { u8 type, u16 length, data }. type & 0x80 = critical: a reader
 *              that doesn't know a critical type must refuse the file
 *              ("unsupported-feature"); unknown non-critical types are kept and
 *              ignored. Version 1 writes none.
 *    u32 length + sealed header: STASHENC v2 raw-key envelope of the header JSON
 *              (title, parent, order, dates, tags, links, attachments, other
 *              frontmatter), padded with spaces to a multiple of 256 bytes
 *    u32 length + sealed body: STASHENC v2 raw-key envelope of the note text
 *              (UTF-8 markdown, no frontmatter)
 *    end of file — nothing may follow
 *
 *  All integers big-endian. Each sealed part's GCM additional data is its own
 *  envelope header, then P, then a one-byte part tag ('H' header, 'B' body), so:
 *    - editing any byte of P breaks both parts;
 *    - a part copied from another note, or from an older save of this note (a
 *      different saveId), fails to open;
 *    - the header and body of one file can't be swapped with each other.
 *  Not detected: replacing the WHOLE file with an older complete copy of it.
 *
 *  What P reveals: that this is a secure note, its id, which key sealed it, and
 *  the sizes of the two parts (the header is padded; the body isn't, so the body
 *  size shows roughly how long the note is). Never in P: title, parent, order,
 *  dates, tags, links, attachment names, author, folder path, any frontmatter
 *  value, a content hash or a save counter.
 *
 *  Reads never throw on file content: every problem comes back as a
 *  SecureFailure so the caller can tell "damaged" from "sealed with another key"
 *  from "made by a newer Stashpad". */

export const SECURE_NOTE_EXT = "stashsec";
export const SECURE_FORMAT_VERSION = 1;

const MAGIC = new Uint8Array([0x53, 0x54, 0x41, 0x53, 0x48, 0x53, 0x45, 0x43]); // "STASHSEC"
export const SECURE_SAVE_ID_LEN = 16;
export const SECURE_MAX_ID_LEN = 64;

/** Size caps (design §11: 16 MB of text, 1 MB of note info). The header cap is
 *  on the PADDED header, the body cap on the UTF-8 body. */
export const SECURE_MAX_HEADER_BYTES = 1024 * 1024;
export const SECURE_MAX_BODY_BYTES = 16 * 1024 * 1024;
const HEADER_PAD = 256;

/** A raw-key STASHENC v2 envelope (stash-crypto.ts encryptWithKey) is a 32-byte
 *  header (magic 8, version 1, kdf 1, params 4+4+1, saltLen 1 = 0, iv 12), then
 *  the ciphertext, then the 16-byte GCM tag. Mirrored here so the file can be
 *  checked for shape before any decryption. */
const ENV_MAGIC = new Uint8Array([0x53, 0x54, 0x41, 0x53, 0x48, 0x45, 0x4e, 0x43]); // "STASHENC"
const ENV_VERSION = 2;
const ENV_KDF_RAW = 3;
const ENV_HEADER_LEN = 32;
const ENV_TAG_LEN = 16;
const ENV_OVERHEAD = ENV_HEADER_LEN + ENV_TAG_LEN;

const MAX_EXT_AREA = 0xffff;
export const SECURE_MAX_PREFIX_BYTES = MAGIC.length + 1 + 1 + SECURE_MAX_ID_LEN + 1 + SECURE_MAX_ID_LEN + SECURE_SAVE_ID_LEN + 2 + MAX_EXT_AREA;
/** Largest file a reader will even look at. Anything bigger is refused before
 *  it is read into memory. */
export const SECURE_MAX_FILE_BYTES = SECURE_MAX_PREFIX_BYTES
  + 4 + SECURE_MAX_HEADER_BYTES + ENV_OVERHEAD
  + 4 + SECURE_MAX_BODY_BYTES + ENV_OVERHEAD;

const PART_HEADER = 0x48; // 'H'
const PART_BODY = 0x42;   // 'B'

export interface SecureKey {
  /** The folder key's id (StashKey.keyId). Stored in P so a reader can tell a
   *  note sealed with a different key without trying to decrypt it. */
  keyId: string;
  /** The 32-byte folder key, unwrapped. Never written anywhere by this module. */
  dek: Uint8Array;
  /** 0.635.0 (Replace key): older folder keys, for READING only. A file
   *  sealed with one of these opens; every write seals with `keyId`/`dek`
   *  above, never with these (secureKeyFor). */
  previous?: readonly SecureKey[];
}

/** 0.635.0: defined in secure-file-format.ts (this module already imports
 *  from it; the other way round would be a cycle at run time). */
export { secureKeyFor };

export interface SecureExtension { type: number; data: Uint8Array; }

export interface SecurePrefix {
  version: number;
  noteId: string;
  keyId: string;
  /** Hex of the 16 random bytes picked for this save. */
  saveId: string;
  extensions: SecureExtension[];
}

/** Everything about a note that Stashpad needs to list it without opening the
 *  body. Sealed; nothing here is ever on disk in the clear. */
export interface SecureNoteHeader {
  v: 1;
  /** Must equal the prefix's noteId. */
  id: string;
  /** Parent note id, or ROOT_ID. */
  parent: string;
  /** Manual sibling order. Secure folders keep it here instead of the plain
   *  `.stashpad-order.json` sidecar, which would show the folder's structure. */
  position?: number;
  created: string;
  modified?: string;
  title: string;
  /** The tags set on the note itself ("task", and any carried in with its
   *  frontmatter). Header patches change these; "task" here makes it a task. */
  tags: string[];
  /** 0.632.0: the #tags written in the text, worked out on every save
   *  (secure-tags.ts). Search and Find use these as well as `tags`; they
   *  never make a note a task. Absent when the text has none (and on notes
   *  last saved before 0.632.0). */
  bodyTags?: string[];
  links: string[];
  /** The ids of the note's attached files (0.630.0: `files` below, in the
   *  same order; kept so the header reads like a plain note's frontmatter). */
  attachments: string[];
  /** 0.630.0 (step 6): the note's attached files, each sealed in its own
   *  `.stashatt` (secure-file-format.ts). Name, type and size are kept HERE
   *  so the list can show the files without opening any of them. Absent on
   *  notes without files (and on every note written before 0.630.0). */
  files?: SecureFileRef[];
  /** The rest of the note's frontmatter (due, completed, color, author, …),
   *  minus the keys this header holds itself (SECURE_HEADER_OWNED_KEYS). */
  fm: Record<string, unknown>;
}

/** Frontmatter keys `fm` must not carry: the header holds them itself, or
 *  they're recovery links that would name other notes in the clear if the note
 *  were ever exported as-is. */
export const SECURE_HEADER_OWNED_KEYS: readonly string[] = [
  "id", "parent", "position", "created", "modified", "attachments", "files", "bodyTags",
  "parentLink", "children", "okfParent", "okfChildren", "__proto__",
];

export interface SecureNoteInput {
  header: SecureNoteHeader;
  body: string;
  extensions?: SecureExtension[];
}

export type SecureFailure =
  | "missing"             // no file at that path
  | "io"                  // the file couldn't be read
  | "not-stashsec"        // not a secure note at all
  | "unsupported-version" // made by a newer (or unknown) format version
  | "unsupported-feature" // uses a critical extension this version doesn't know
  | "truncated"           // ends early
  | "malformed"           // bytes don't fit the layout (bad lengths, ids, trailing bytes)
  | "oversized"           // over the size caps; refused before decrypting
  | "id-mismatch"         // file name doesn't match the id inside (e.g. a sync conflict copy)
  | "other-key"           // sealed with a different folder key; not decrypted
  | "decrypt-failed"      // the key fits but a part won't open: damaged or tampered
  | "bad-header"          // the header opened but isn't a valid note header
  | "bad-body";           // the body opened but isn't valid UTF-8

export type SecureResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: SecureFailure; detail: string; prefix?: SecurePrefix };

export interface ParsedSecureFile {
  prefix: SecurePrefix;
  /** The exact prefix bytes, as authenticated by both parts. */
  prefixBytes: Uint8Array;
  headerEnvelope: Uint8Array;
  bodyEnvelope: Uint8Array;
}

const fail = <T>(reason: SecureFailure, detail: string, prefix?: SecurePrefix): SecureResult<T> =>
  ({ ok: false, reason, detail, ...(prefix ? { prefix } : {}) });

// ---- ids and paths ----

/** A note id that can name a `.stashsec` file: lowercase letters, digits, `_`
 *  and `-`, starting with a letter or digit, at most 64 characters. Stashpad's
 *  own ids (id-service.ts) always fit; converting a folder must re-map any that
 *  don't. */
export function isSecureNoteId(s: unknown): s is string {
  return typeof s === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(s);
}

/** A folder key id: 1–64 printable ASCII characters, no spaces. */
export function isSecureKeyId(s: unknown): s is string {
  return typeof s === "string" && /^[\x21-\x7e]{1,64}$/.test(s);
}

export function secureNoteFileName(noteId: string): string {
  return `${noteId}.${SECURE_NOTE_EXT}`;
}

/** True if the path's file name ends in `.stashsec` (any name). */
export function isSecureNotePath(path: string): boolean {
  return path.endsWith(`.${SECURE_NOTE_EXT}`);
}

/** 0.623.0: deleted secure notes move, still sealed and byte for byte the
 *  same, into this subfolder of their secure folder (step 4c; design §11).
 *  Not `trash` (that name belongs to the per-folder trash of normal folders)
 *  and not dot-prefixed (Obsidian Sync never copies dot folders, so a delete
 *  would never reach other devices). */
export const SECURE_TRASH_DIR = "_trash";

/** Where `noteId` of `folder` goes when deleted. */
export function secureTrashPath(folder: string, noteId: string): string {
  const base = folder.replace(/\/+$/, "");
  return `${base ? `${base}/` : ""}${SECURE_TRASH_DIR}/${secureNoteFileName(noteId)}`;
}

/** The secure folder a trashed note belongs to (`<folder>/_trash/x.stashsec`
 *  → `<folder>`), or null when `path` isn't a `.stashsec` in a `_trash`
 *  folder. */
export function secureTrashOwner(path: string): string | null {
  if (!isSecureNotePath(path)) return null;
  const parts = path.split("/");
  if (parts.length < 2 || parts[parts.length - 2] !== SECURE_TRASH_DIR) return null;
  return parts.slice(0, -2).join("/");
}

/** The note id a `.stashsec` path's file name gives, or null when the name isn't
 *  `<valid id>.stashsec` (a conflict copy like `abc (1).stashsec`, say). */
export function secureNoteIdFromPath(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const suffix = `.${SECURE_NOTE_EXT}`;
  if (!name.endsWith(suffix)) return null;
  const id = name.slice(0, -suffix.length);
  return isSecureNoteId(id) ? id : null;
}

// ---- small byte helpers ----

const enc = new TextEncoder();
/** Strict UTF-8: invalid bytes fail instead of turning into U+FFFD, and a
 *  leading byte-order mark is KEPT (the default decoder drops it, so a note
 *  starting with one would lose it on every save). */
const utf8Strict = () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function concat(...parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function u16(v: number): Uint8Array { return new Uint8Array([(v >>> 8) & 0xff, v & 0xff]); }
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

/** Reads forward through a byte array; every read returns null past the end. */
class Cursor {
  o = 0;
  constructor(private b: Uint8Array) {}
  u8(): number | null { return this.o + 1 <= this.b.length ? this.b[this.o++] : null; }
  u16(): number | null {
    if (this.o + 2 > this.b.length) return null;
    const v = (this.b[this.o] << 8) | this.b[this.o + 1];
    this.o += 2;
    return v;
  }
  u32(): number | null {
    if (this.o + 4 > this.b.length) return null;
    const b = this.b, o = this.o;
    this.o += 4;
    return (b[o] * 0x1000000) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  }
  take(n: number): Uint8Array | null {
    if (this.o + n > this.b.length) return null;
    const out = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  get rest(): number { return this.b.length - this.o; }
}

// ---- extensions ----

/** Extension types this version understands. None yet. */
const KNOWN_EXTENSION_TYPES = new Set<number>();

function encodeExtensions(exts: SecureExtension[]): Uint8Array {
  const seen = new Set<number>();
  const parts: Uint8Array[] = [];
  for (const e of exts) {
    if (!Number.isInteger(e.type) || e.type < 0 || e.type > 0xff) throw new Error("Secure note extension type must be 0–255.");
    if (seen.has(e.type)) throw new Error(`Secure note extension ${e.type} appears twice.`);
    seen.add(e.type);
    if (e.data.length > 0xffff) throw new Error("Secure note extension is too large.");
    parts.push(new Uint8Array([e.type]), u16(e.data.length), e.data);
  }
  const area = concat(...parts);
  if (area.length > MAX_EXT_AREA) throw new Error("Secure note extensions are too large.");
  return area;
}

function parseExtensions(area: Uint8Array): { exts: SecureExtension[] } | { reason: "malformed" | "unsupported-feature"; detail: string } {
  const c = new Cursor(area);
  const exts: SecureExtension[] = [];
  const seen = new Set<number>();
  while (c.rest > 0) {
    const type = c.u8();
    const len = c.u16();
    if (type === null || len === null) return { reason: "malformed", detail: "extension entry is cut short" };
    const data = c.take(len);
    if (data === null) return { reason: "malformed", detail: "extension data runs past the extension area" };
    if (seen.has(type)) return { reason: "malformed", detail: `extension ${type} appears twice` };
    seen.add(type);
    if ((type & 0x80) && !KNOWN_EXTENSION_TYPES.has(type)) {
      return { reason: "unsupported-feature", detail: `uses extension ${type}, which this version of Stashpad doesn't know` };
    }
    exts.push({ type, data: data.slice() });
  }
  return { exts };
}

// ---- header ----

/** Null when `h` is a valid note header, else what's wrong with it. Unknown
 *  top-level fields are allowed (and kept) so a newer minor addition survives a
 *  round trip through this version. */
export function validateSecureHeader(h: unknown): string | null {
  if (!h || typeof h !== "object" || Array.isArray(h)) return "header is not an object";
  const x = h as Record<string, unknown>;
  if (x.v !== 1) return "header version is not 1";
  if (!isSecureNoteId(x.id)) return "header id is not a valid note id";
  if (typeof x.parent !== "string" || !(x.parent === ROOT_ID || isSecureNoteId(x.parent))) return "header parent is not a note id";
  if (x.parent === x.id) return "header parent is the note itself";
  if (x.position !== undefined && !(typeof x.position === "number" && Number.isFinite(x.position))) return "header position is not a number";
  if (typeof x.created !== "string" || x.created === "") return "header created is missing";
  if (x.modified !== undefined && typeof x.modified !== "string") return "header modified is not text";
  if (typeof x.title !== "string") return "header title is not text";
  for (const k of ["tags", "links", "attachments"] as const) {
    const v = x[k];
    if (!Array.isArray(v) || !v.every((s) => typeof s === "string")) return `header ${k} is not a list of text`;
  }
  // 0.632.0: the #tags from the text, when it has any.
  if (x.bodyTags !== undefined) {
    const v = x.bodyTags;
    if (!Array.isArray(v) || !v.every((s) => typeof s === "string" && s !== "")) return "header bodyTags is not a list of text";
  }
  // 0.630.0: attached files, when the note has any.
  if (x.files !== undefined) {
    const bad = validateSecureFileRefs(x.files);
    if (bad) return `header files: ${bad}`;
  }
  const fm = x.fm;
  if (!fm || typeof fm !== "object" || Array.isArray(fm)) return "header fm is not an object";
  for (const k of Object.keys(fm)) {
    if (SECURE_HEADER_OWNED_KEYS.includes(k)) return `header fm carries "${k}", which the header owns`;
  }
  return null;
}

function encodeHeaderPlain(h: SecureNoteHeader): Uint8Array {
  const json = enc.encode(JSON.stringify(h));
  const padded = Math.max(HEADER_PAD, Math.ceil(json.length / HEADER_PAD) * HEADER_PAD);
  if (padded > SECURE_MAX_HEADER_BYTES) throw new Error(`This note's info is over the ${SECURE_MAX_HEADER_BYTES / 1024 / 1024} MB limit.`);
  const out = new Uint8Array(padded).fill(0x20);
  out.set(json, 0);
  return out;
}

// ---- encode ----

function encodePrefix(noteId: string, keyId: string, saveId: Uint8Array, exts: SecureExtension[]): Uint8Array {
  const area = encodeExtensions(exts);
  return concat(
    MAGIC, new Uint8Array([SECURE_FORMAT_VERSION]),
    new Uint8Array([noteId.length]), enc.encode(noteId),
    new Uint8Array([keyId.length]), enc.encode(keyId),
    saveId,
    u16(area.length), area,
  );
}

function checkKey(key: SecureKey): void {
  if (!isSecureKeyId(key.keyId)) throw new Error("Secure note key id is not valid.");
  if (!(key.dek instanceof Uint8Array) || key.dek.length !== 32) throw new Error("Secure note key must be 32 bytes.");
}

/** Seal one note into `.stashsec` bytes. Throws on invalid input (bad header,
 *  over a size cap, bad key): those are caller bugs, never file content. A fresh
 *  random saveId is picked every call. */
export async function encodeSecureNote(input: SecureNoteInput, key: SecureKey): Promise<Uint8Array> {
  checkKey(key);
  const bad = validateSecureHeader(input.header);
  if (bad) throw new Error(`Can't seal this note: ${bad}.`);
  if (typeof input.body !== "string") throw new Error("Can't seal this note: the body is not text.");
  const body = enc.encode(input.body);
  if (body.length > SECURE_MAX_BODY_BYTES) throw new Error(`This note is over the ${SECURE_MAX_BODY_BYTES / 1024 / 1024} MB limit.`);
  const headerPlain = encodeHeaderPlain(input.header);

  const saveId = crypto.getRandomValues(new Uint8Array(SECURE_SAVE_ID_LEN));
  const p = encodePrefix(input.header.id, key.keyId, saveId, input.extensions ?? []);
  const headerEnv = await encryptWithKey(headerPlain, key.dek, concat(p, new Uint8Array([PART_HEADER])));
  const bodyEnv = await encryptWithKey(body, key.dek, concat(p, new Uint8Array([PART_BODY])));
  return concat(p, u32(headerEnv.length), headerEnv, u32(bodyEnv.length), bodyEnv);
}

// ---- parse (no crypto) ----

function envelopeShapeOk(env: Uint8Array): boolean {
  return startsWith(env, ENV_MAGIC)
    && env[8] === ENV_VERSION && env[9] === ENV_KDF_RAW
    && env[19] === 0                 // raw key: no salt
    && env.length >= ENV_OVERHEAD;
}

/** Split a `.stashsec` file into its prefix and two sealed parts and check every
 *  length and field, without decrypting anything. */
export function parseSecureFile(bytes: Uint8Array): SecureResult<ParsedSecureFile> {
  if (bytes.length > SECURE_MAX_FILE_BYTES) return fail("oversized", `file is ${bytes.length} bytes, over the limit`);
  if (bytes.length < MAGIC.length) {
    return startsWith(MAGIC, bytes) ? fail("truncated", "file ends inside the magic") : fail("not-stashsec", "not a secure note");
  }
  if (!startsWith(bytes, MAGIC)) return fail("not-stashsec", "not a secure note");
  const c = new Cursor(bytes);
  c.o = MAGIC.length;
  const version = c.u8();
  if (version === null) return fail("truncated", "file ends before the version");
  if (version !== SECURE_FORMAT_VERSION) return fail("unsupported-version", `format version ${version}`);

  const idLen = c.u8();
  if (idLen === null) return fail("truncated", "file ends before the note id");
  if (idLen < 1 || idLen > SECURE_MAX_ID_LEN) return fail("malformed", "note id length is out of range");
  const idBytes = c.take(idLen);
  if (idBytes === null) return fail("truncated", "file ends inside the note id");
  const noteId = asciiOf(idBytes);
  if (!isSecureNoteId(noteId)) return fail("malformed", "note id has characters it can't have");

  const keyLen = c.u8();
  if (keyLen === null) return fail("truncated", "file ends before the key id");
  if (keyLen < 1 || keyLen > SECURE_MAX_ID_LEN) return fail("malformed", "key id length is out of range");
  const keyBytes = c.take(keyLen);
  if (keyBytes === null) return fail("truncated", "file ends inside the key id");
  const keyId = asciiOf(keyBytes);
  if (!isSecureKeyId(keyId)) return fail("malformed", "key id has characters it can't have");

  const saveId = c.take(SECURE_SAVE_ID_LEN);
  if (saveId === null) return fail("truncated", "file ends inside the save id");
  const extLen = c.u16();
  if (extLen === null) return fail("truncated", "file ends before the extension area");
  const area = c.take(extLen);
  if (area === null) return fail("truncated", "file ends inside the extension area");

  const partial: SecurePrefix = { version, noteId, keyId, saveId: toHex(saveId), extensions: [] };
  const ex = parseExtensions(area);
  if ("reason" in ex) return fail(ex.reason, ex.detail, partial);
  const prefix: SecurePrefix = { ...partial, extensions: ex.exts };
  const prefixBytes = bytes.slice(0, c.o);

  const hLen = c.u32();
  if (hLen === null) return fail("truncated", "file ends before the sealed header", prefix);
  if (hLen > SECURE_MAX_HEADER_BYTES + ENV_OVERHEAD) return fail("oversized", "sealed header is over the limit", prefix);
  if (hLen < ENV_OVERHEAD) return fail("malformed", "sealed header is too short", prefix);
  const headerEnvelope = c.take(hLen);
  if (headerEnvelope === null) return fail("truncated", "file ends inside the sealed header", prefix);

  const bLen = c.u32();
  if (bLen === null) return fail("truncated", "file ends before the sealed body", prefix);
  if (bLen > SECURE_MAX_BODY_BYTES + ENV_OVERHEAD) return fail("oversized", "sealed body is over the limit", prefix);
  if (bLen < ENV_OVERHEAD) return fail("malformed", "sealed body is too short", prefix);
  const bodyEnvelope = c.take(bLen);
  if (bodyEnvelope === null) return fail("truncated", "file ends inside the sealed body", prefix);

  if (c.rest !== 0) return fail("malformed", `${c.rest} unexpected bytes after the sealed body`, prefix);
  if (!envelopeShapeOk(headerEnvelope) || !envelopeShapeOk(bodyEnvelope)) return fail("malformed", "a sealed part isn't a raw-key envelope", prefix);
  const headerPlainLen = hLen - ENV_OVERHEAD;
  if (headerPlainLen === 0 || headerPlainLen % HEADER_PAD !== 0) return fail("malformed", "sealed header isn't padded", prefix);

  return { ok: true, value: { prefix, prefixBytes, headerEnvelope: headerEnvelope.slice(), bodyEnvelope: bodyEnvelope.slice() } };
}

// ---- decode ----

export interface SecureDecodeOptions {
  /** The id the file's NAME gives (secureNoteIdFromPath). When given and it
   *  differs from the id inside — including null, for a name that isn't
   *  `<id>.stashsec` — the result is "id-mismatch". Omit (or undefined) to skip. */
  expectedNoteId?: string | null;
}

async function openPart(env: Uint8Array, key: SecureKey, prefixBytes: Uint8Array, tag: number): Promise<Uint8Array | null> {
  try {
    return await decryptWithKey(env, key.dek, concat(prefixBytes, new Uint8Array([tag])));
  } catch { return null; }
}

/** Parse, then the checks that need no key material: name vs id, then key id. */
function openable(bytes: Uint8Array, key: SecureKey, opts: SecureDecodeOptions): SecureResult<ParsedSecureFile> {
  const parsed = parseSecureFile(bytes);
  if (!parsed.ok) return parsed;
  const { prefix } = parsed.value;
  if (opts.expectedNoteId !== undefined && opts.expectedNoteId !== prefix.noteId) {
    return fail("id-mismatch", `file name says ${opts.expectedNoteId ?? "(not a note name)"}, the note inside is ${prefix.noteId}`, prefix);
  }
  if (!secureKeyFor(key, prefix.keyId)) return fail("other-key", `sealed with key ${prefix.keyId}`, prefix);
  return parsed;
}

async function openHeader(p: ParsedSecureFile, key: SecureKey): Promise<SecureResult<SecureNoteHeader>> {
  const plain = await openPart(p.headerEnvelope, key, p.prefixBytes, PART_HEADER);
  if (!plain) return fail("decrypt-failed", "the note info won't open (damaged or changed)", p.prefix);
  let h: unknown;
  try { h = JSON.parse(utf8Strict().decode(plain)); }
  catch { return fail("bad-header", "the note info isn't valid JSON", p.prefix); }
  const bad = validateSecureHeader(h);
  if (bad) return fail("bad-header", bad, p.prefix);
  if ((h as SecureNoteHeader).id !== p.prefix.noteId) return fail("bad-header", "header id differs from the file's note id", p.prefix);
  return { ok: true, value: h as SecureNoteHeader };
}

/** Open just the header (for listing). The body is never decrypted. */
export async function decodeSecureHeader(bytes: Uint8Array, key: SecureKey, opts: SecureDecodeOptions = {}): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader }>> {
  checkKey(key);
  const p = openable(bytes, key, opts);
  if (!p.ok) return p;
  const use = secureKeyFor(key, p.value.prefix.keyId)!;   // openable checked it
  const h = await openHeader(p.value, use);
  if (!h.ok) return h;
  return { ok: true, value: { prefix: p.value.prefix, header: h.value } };
}

/** Open the header and the body. */
export async function decodeSecureNote(bytes: Uint8Array, key: SecureKey, opts: SecureDecodeOptions = {}): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader; body: string }>> {
  checkKey(key);
  const p = openable(bytes, key, opts);
  if (!p.ok) return p;
  const use = secureKeyFor(key, p.value.prefix.keyId)!;   // openable checked it
  const h = await openHeader(p.value, use);
  if (!h.ok) return h;
  const plain = await openPart(p.value.bodyEnvelope, use, p.value.prefixBytes, PART_BODY);
  if (!plain) return fail("decrypt-failed", "the note text won't open (damaged or changed)", p.value.prefix);
  let body: string;
  try { body = utf8Strict().decode(plain); }
  catch { return fail("bad-body", "the note text isn't valid UTF-8", p.value.prefix); }
  return { ok: true, value: { prefix: p.value.prefix, header: h.value, body } };
}
