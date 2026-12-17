// Run via `node scripts/tests/run.mjs`.
// 0.616.0: secure folders step 1 — the `.stashsec` note format
// (src/secure-note-format.ts), its store (src/secure-note-store.ts), and the
// optional extra AAD on the raw-key envelopes (src/stash-crypto.ts).
import { encryptWithKey, decryptWithKey } from "../../src/stash-crypto";
import {
  SECURE_MAX_BODY_BYTES, SECURE_MAX_HEADER_BYTES, SECURE_MAX_FILE_BYTES, SECURE_NOTE_EXT,
  encodeSecureNote, decodeSecureNote, decodeSecureHeader, parseSecureFile, validateSecureHeader,
  isSecureNoteId, isSecureKeyId, secureNoteIdFromPath, isSecureNotePath, secureNoteFileName,
  type SecureKey, type SecureNoteHeader, type SecureNoteInput,
} from "../../src/secure-note-format";
import { SecureNoteStore, secureNoteStagingPaths, isSecureNoteStagingFile } from "../../src/secure-note-store";
import { ROOT_ID } from "../../src/types";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const te = new TextEncoder();
const td = new TextDecoder();
const hex = (u: Uint8Array) => Buffer.from(u).toString("hex");
const unhex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
function concat(...ps: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(ps.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of ps) { out.set(p, o); o += p.length; }
  return out;
}
const b = (...xs: number[]) => new Uint8Array(xs);
const u16 = (v: number) => b((v >>> 8) & 0xff, v & 0xff);
const u32 = (v: number) => b((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
const why = (r: any): string => (r.ok ? "ok" : r.reason);
async function throws(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e) { return (e as Error).message; }
}

// Control the random source (IVs, save ids) for byte-exact checks.
const realRandom = crypto.getRandomValues.bind(crypto);
function fixedRandom(fill: (a: Uint8Array) => void): void {
  (crypto as any).getRandomValues = (a: Uint8Array) => { fill(a); return a; };
}
function restoreRandom(): void { (crypto as any).getRandomValues = realRandom; }

// =====================================================================
// A. Raw-key envelopes: no extra AAD must stay byte-identical to 0.615.0.
// =====================================================================

// Captured from the UNMODIFIED 0.615.0 src/stash-crypto.ts (sha256 df30212f…),
// with crypto.getRandomValues filling 0x07 and key bytes 0..31.
const K32 = new Uint8Array(32).map((_, i) => i);
const GOLDEN: Record<string, { pt: Uint8Array; env: string }> = {
  empty: { pt: new Uint8Array(0), env: "5354415348454e43020300000000000000000000070707070707070707070707d24c93d4b3b923a2f5197f0641b25b38" },
  hello: { pt: te.encode("hello secure folders"), env: "5354415348454e43020300000000000000000000070707070707070707070707670fca30002fa491a5e861e5a0379bf7c539ff0067dfe792ffb9a41a3899b3628f255325" },
  bytes: { pt: new Uint8Array(70).map((_, i) => (i * 37) & 0xff), env: "5354415348454e430203000000000000000000000707070707070707070707070f4fec33fbb609f7eed061173cb0f2b0f12917cc6cfeaf4a86269c1d08ef646087811b71b5198a31ca13b3ca9e967fed4b5d89165108cff885d58365c16975eb05c07a9d5d31cae2b3e58af6b5d9e763030e04c002d0" },
};

async function webCryptoOpen(env: Uint8Array, key: Uint8Array, extra = new Uint8Array(0)): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: env.slice(20, 32), additionalData: concat(env.slice(0, 32), extra) }, k, env.slice(32));
  return new Uint8Array(pt);
}

for (const [name, g] of Object.entries(GOLDEN)) {
  fixedRandom((a) => a.fill(0x07));
  try {
    eq(hex(await encryptWithKey(g.pt, K32)), g.env, `no extra AAD: "${name}" is byte-identical to 0.615.0`);
    eq(hex(await encryptWithKey(g.pt, K32, new Uint8Array(0))), g.env, `empty extra AAD: "${name}" is byte-identical to 0.615.0`);
  } finally { restoreRandom(); }
  eq(hex(await decryptWithKey(unhex(g.env), K32)), hex(g.pt), `a 0.615.0 envelope ("${name}") still opens`);
  eq(hex(await webCryptoOpen(unhex(g.env), K32)), hex(g.pt), `"${name}" opens with plain WebCrypto, AAD = the envelope header`);
}
{
  const extra = te.encode("bound-to-this");
  const env = await encryptWithKey(te.encode("payload"), K32, extra);
  eq(td.decode(await decryptWithKey(env, K32, extra)), "payload", "an envelope opens with the extra AAD it was sealed with");
  eq(td.decode(await webCryptoOpen(env, K32, extra)), "payload", "plain WebCrypto: the AAD is the envelope header followed by the extra bytes");
  const others: Array<[string, Uint8Array | undefined]> = [
    ["none", undefined], ["empty", new Uint8Array(0)], ["one byte different", te.encode("bound-to-thiz")],
    ["one byte longer", concat(extra, b(0))], ["one byte shorter", extra.slice(0, -1)],
  ];
  for (const [label, x] of others) {
    assert((await throws(() => decryptWithKey(env, K32, x))) !== null, `extra AAD "${label}" doesn't open it`);
  }
  assert((await throws(() => decryptWithKey(unhex(GOLDEN.hello.env), K32, extra))) !== null,
    "a 0.615.0 envelope doesn't open WITH extra AAD (the two kinds can't be swapped)");
}

// =====================================================================
// B. The .stashsec format.
// =====================================================================

const KEY: SecureKey = { keyId: "key00001", dek: new Uint8Array(32).map((_, i) => 200 - i) };
const KEY_OTHER_ID: SecureKey = { keyId: "key00002", dek: KEY.dek };          // same bytes, different id
const KEY_WRONG_DEK: SecureKey = { keyId: "key00001", dek: new Uint8Array(32).fill(9) };

function hdr(id: string, over: Partial<SecureNoteHeader> = {}): SecureNoteHeader {
  return { v: 1, id, parent: ROOT_ID, created: "2026-11-21T12:00:00.000Z", title: `Title of ${id}`,
    tags: [], links: [], attachments: [], fm: {}, ...over };
}
const note = (id: string, body = `Body of ${id}`, over: Partial<SecureNoteHeader> = {}): SecureNoteInput =>
  ({ header: hdr(id, over), body });
const pad = (s: string) => { const j = te.encode(s); const out = new Uint8Array(Math.max(256, Math.ceil(j.length / 256) * 256)).fill(0x20); out.set(j); return out; };
const MAGIC = te.encode("STASHSEC");

/** Build a file by hand from the documented layout (an independent copy of the
 *  spec, so the encoder can be checked against it). */
function prefixOf(o: { noteId: string; keyId: string; saveId: Uint8Array; ext?: Uint8Array; version?: number }): Uint8Array {
  const ext = o.ext ?? new Uint8Array(0);
  return concat(MAGIC, b(o.version ?? 1), b(o.noteId.length), te.encode(o.noteId), b(o.keyId.length), te.encode(o.keyId), o.saveId, u16(ext.length), ext);
}
async function craft(o: { p: Uint8Array; headerPlain: Uint8Array; bodyPlain: Uint8Array; dek?: Uint8Array; tagH?: number; tagB?: number }): Promise<Uint8Array> {
  const dek = o.dek ?? KEY.dek;
  const h = await encryptWithKey(o.headerPlain, dek, concat(o.p, b(o.tagH ?? 0x48)));
  const bd = await encryptWithKey(o.bodyPlain, dek, concat(o.p, b(o.tagB ?? 0x42)));
  return concat(o.p, u32(h.length), h, u32(bd.length), bd);
}
function parts(bytes: Uint8Array) {
  const p = parseSecureFile(bytes);
  if (!p.ok) throw new Error(`test setup: ${p.reason}`);
  return p.value;
}
const assemble = (p: Uint8Array, h: Uint8Array, bd: Uint8Array) => concat(p, u32(h.length), h, u32(bd.length), bd);

// ---- ids and paths ----
for (const id of ["abc123", "a", "9x", "a-b_c", "z".repeat(64)]) assert(isSecureNoteId(id), `"${id}" is a valid note id`);
for (const id of ["", "ABC", "a b", "-ab", "_ab", ".ab", "a/b", "é", "z".repeat(65), "ab\n"]) assert(!isSecureNoteId(id), `"${id}" is not a valid note id`);
assert(!isSecureNoteId(123 as unknown), "a number is not a note id");
for (const k of ["key00001", "K-1", "!~", "x".repeat(64)]) assert(isSecureKeyId(k), `"${k}" is a valid key id`);
for (const k of ["", "a b", "é", "x".repeat(65), "a\tb"]) assert(!isSecureKeyId(k), `"${k}" is not a valid key id`);
eq(SECURE_NOTE_EXT, "stashsec", "extension");
eq(secureNoteFileName("abc123"), "abc123.stashsec", "file name");
eq(secureNoteIdFromPath("F/G/abc123.stashsec"), "abc123", "id from a path");
eq(secureNoteIdFromPath("abc123.stashsec"), "abc123", "id from a bare name");
eq(secureNoteIdFromPath("F/abc123 (1).stashsec"), null, "a conflict-copy name gives no id");
eq(secureNoteIdFromPath("F/abc123.md"), null, "a .md gives no id");
eq(secureNoteIdFromPath("F/.abc123.stashsec.tmp"), null, "a staging file gives no id");
assert(isSecureNotePath("F/abc (1).stashsec") && !isSecureNotePath("F/abc.stashsec.bak"), "isSecureNotePath");

// ---- round trips ----
const roundTrips: Array<[string, SecureNoteInput]> = [
  ["plain", note("abc123")],
  ["unicode everywhere", note("uni001", "Ünïcødé 👩‍👩‍👧 עברית é \u{1F600}\n- [ ] task", {
    title: "日本語のタイトル", tags: ["#tag", "task"], links: ["xyz789"], attachments: ["photo 1.png"],
    fm: { due: "2026-12-01", color: "red", reactions: { "👍": ["a1"] }, n: 3, t: true, z: null, arr: [1, "two"], title: "a user title property" },
    position: 2.5, modified: "2026-11-21T13:00:00.000Z" })],
  ["empty body", note("emp001", "")],
  ["leading byte-order mark, CRLF", note("bom001", "﻿line one\r\nline two\r\n")],
  ["lone surrogate in the header", note("sur001", "x", { title: "bad \uD800 half" })],
  ["child note", note("chi001", "child", { parent: "par001" })],
  ["unknown future header field kept", { header: { ...hdr("fut001"), futureField: { a: 1 } } as SecureNoteHeader, body: "x" }],
];
for (const [label, input] of roundTrips) {
  const bytes = await encodeSecureNote(input, KEY);
  const r = await decodeSecureNote(bytes, KEY, { expectedNoteId: input.header.id });
  if (!r.ok) { assert(false, `round trip "${label}": ${r.reason} ${r.detail}`); continue; }
  eq(r.value.header, input.header, `round trip "${label}": header`);
  eq(r.value.body, input.body, `round trip "${label}": body`);
  eq([r.value.prefix.version, r.value.prefix.noteId, r.value.prefix.keyId, r.value.prefix.saveId.length], [1, input.header.id, KEY.keyId, 32], `round trip "${label}": prefix`);
  const h = await decodeSecureHeader(bytes, KEY);
  assert(h.ok && JSON.stringify(h.value.header) === JSON.stringify(input.header), `round trip "${label}": header alone`);
}
{
  // A lone surrogate in the BODY becomes U+FFFD, as it would in any UTF-8 file.
  const r = await decodeSecureNote(await encodeSecureNote(note("sur002", "\uD800x"), KEY), KEY);
  assert(r.ok && r.value.body === "�x", "a lone surrogate in the body comes back as U+FFFD");
}

// ---- the encoder writes exactly the documented layout ----
{
  let n = 0;
  const seq = (a: Uint8Array) => { for (let i = 0; i < a.length; i++) a[i] = (n++ * 131 + 7) & 0xff; };
  const input = note("lay001", "layout check", { title: "T", tags: ["x"] });
  let viaEncoder: Uint8Array, viaSpec: Uint8Array;
  fixedRandom(seq);
  try {
    viaEncoder = await encodeSecureNote(input, KEY);
    n = 0;
    const saveId = crypto.getRandomValues(new Uint8Array(16));
    viaSpec = await craft({ p: prefixOf({ noteId: "lay001", keyId: KEY.keyId, saveId }), headerPlain: pad(JSON.stringify(input.header)), bodyPlain: te.encode(input.body) });
  } finally { restoreRandom(); }
  eq(hex(viaEncoder), hex(viaSpec), "the encoder's bytes match the layout documented in secure-note-format.ts");
}

// ---- caps ----
{
  const big = "a".repeat(SECURE_MAX_BODY_BYTES);
  const atCap = await encodeSecureNote(note("big001", big), KEY);
  const r = await decodeSecureNote(atCap, KEY);
  assert(r.ok && r.value.body.length === SECURE_MAX_BODY_BYTES, "a body exactly at the cap round-trips");
  assert((await throws(() => encodeSecureNote(note("big002", big + "a"), KEY))) !== null, "a body one byte over the cap is refused");
  assert((await throws(() => encodeSecureNote(note("big003", "é".repeat(SECURE_MAX_BODY_BYTES / 2 + 1)), KEY))) !== null, "the body cap counts bytes, not characters");

  const base = JSON.stringify(hdr("hcap01", { title: "" })).length;
  const hAt = note("hcap01", "x", { title: "t".repeat(SECURE_MAX_HEADER_BYTES - base) });
  const both = await encodeSecureNote({ ...hAt, body: big }, KEY);
  assert((await decodeSecureHeader(both, KEY)).ok, "a header exactly at the cap round-trips");
  assert(both.length <= SECURE_MAX_FILE_BYTES, "a note at both caps is under the file cap");
  const hOver = note("hcap02", "x", { title: "t".repeat(SECURE_MAX_HEADER_BYTES - base + 1) });
  assert((await throws(() => encodeSecureNote(hOver, KEY))) !== null, "a header one byte over the cap is refused");
}

// ---- the header opens without the body ----
{
  const bytes = await encodeSecureNote(note("hb0001", "secret body"), KEY);
  const bad = bytes.slice();
  bad[bad.length - 20] ^= 1;                       // inside the body's ciphertext
  const h = await decodeSecureHeader(bad, KEY);
  assert(h.ok && h.value.header.title === "Title of hb0001", "the header opens even when the body is damaged");
  eq(why(await decodeSecureNote(bad, KEY)), "decrypt-failed", "the whole note doesn't");
}

// ---- nothing private is in the clear ----
{
  const secret = note("sec001", "TOPSECRET-BODY-TEXT", {
    title: "TOPSECRET-TITLE", parent: "parent1", tags: ["TOPSECRET-TAG"], links: ["linked1"],
    attachments: ["TOPSECRET-ATTACH.png"], fm: { author: "TOPSECRET-AUTHOR" }, created: "2026-01-02T03:04:05.000Z", position: 777,
  });
  const s = Buffer.from(await encodeSecureNote(secret, KEY)).toString("latin1");
  for (const needle of ["TOPSECRET", "parent1", "linked1", "2026-01-02", "777", "title", "author", "parent"]) {
    assert(!s.includes(needle), `"${needle}" isn't in the file bytes`);
  }
  assert(s.includes("sec001") && s.includes(KEY.keyId), "the note id and key id ARE in the clear (by design)");
}

// ---- every save is different ----
{
  const one = await encodeSecureNote(note("dup001"), KEY);
  const two = await encodeSecureNote(note("dup001"), KEY);
  assert(parts(one).prefix.saveId !== parts(two).prefix.saveId, "two saves of the same note get different save ids");
  assert(hex(parts(one).headerEnvelope) !== hex(parts(two).headerEnvelope), "and different ciphertext");
}

// ---- swapped or edited parts don't open ----
{
  const a1 = parts(await encodeSecureNote(note("swp001", "first save"), KEY));
  const a2 = parts(await encodeSecureNote(note("swp001", "second save"), KEY));
  const other = parts(await encodeSecureNote(note("swp002", "other note"), KEY));
  eq(why(await decodeSecureNote(assemble(a2.prefixBytes, a2.headerEnvelope, a1.bodyEnvelope), KEY)), "decrypt-failed", "a body from an older save of the same note doesn't open");
  eq(why(await decodeSecureHeader(assemble(a2.prefixBytes, a1.headerEnvelope, a2.bodyEnvelope), KEY)), "decrypt-failed", "a header from an older save doesn't open");
  eq(why(await decodeSecureNote(assemble(a2.prefixBytes, a2.headerEnvelope, other.bodyEnvelope), KEY)), "decrypt-failed", "a body from another note doesn't open");
  eq(why(await decodeSecureHeader(assemble(a2.prefixBytes, other.headerEnvelope, a2.bodyEnvelope), KEY)), "decrypt-failed", "a header from another note doesn't open");
  eq(why(await decodeSecureHeader(assemble(other.prefixBytes, a2.headerEnvelope, a2.bodyEnvelope), KEY)), "decrypt-failed", "another note's prefix on these parts doesn't open");

  // Body of exactly 256 bytes: both parts pass the shape checks, so only the
  // part tag stops the swap.
  const s = parts(await encodeSecureNote(note("swp003", "x".repeat(256)), KEY));
  eq(s.headerEnvelope.length, s.bodyEnvelope.length, "test setup: equal-size parts");
  eq(why(await decodeSecureHeader(assemble(s.prefixBytes, s.bodyEnvelope, s.headerEnvelope), KEY)), "decrypt-failed", "header and body swapped within one file don't open");

  const e = await encodeSecureNote(note("edt001", "body"), KEY);
  const pe = parts(e);
  const saveAt = 8 + 1 + 1 + 6 + 1 + 8;           // magic, version, id len, id, key len, key id
  eq(hex(e.slice(saveAt, saveAt + 16)), pe.prefix.saveId, "test setup: save id offset");
  const flip = e.slice(); flip[saveAt] ^= 0xff;
  eq(why(await decodeSecureNote(flip, KEY)), "decrypt-failed", "an edited save id doesn't open");
  const otherKeyId = e.slice(); otherKeyId.set(te.encode("key00002"), 17);
  eq(why(await decodeSecureNote(otherKeyId, KEY_OTHER_ID)), "decrypt-failed", "a relabelled key id doesn't open, even with the right key bytes");
  const renamed = e.slice(); renamed.set(te.encode("edt002"), 10);
  eq(why(await decodeSecureNote(renamed, KEY, { expectedNoteId: "edt002" })), "decrypt-failed", "an edited note id (with the file renamed to match) doesn't open");
  const withExt = assemble(prefixOf({ noteId: "edt001", keyId: KEY.keyId, saveId: e.slice(saveAt, saveAt + 16), ext: concat(b(0x01), u16(1), b(0x55)) }), pe.headerEnvelope, pe.bodyEnvelope);
  eq(why(await decodeSecureNote(withExt, KEY)), "decrypt-failed", "an extension added to the prefix afterwards doesn't open");
}

// ---- damaged files: every cut, trailing bytes, versions, magic ----
const T = await encodeSecureNote(note("trn001", "some body text"), KEY);
{
  const notTruncated: string[] = [];
  for (let n = 0; n < T.length; n++) {
    const r = await decodeSecureNote(T.slice(0, n), KEY);   // must not throw
    if (why(r) !== "truncated") notTruncated.push(`${n}:${why(r)}`);
  }
  eq(notTruncated, [], `every cut of a ${T.length}-byte note reads as "truncated"`);
  eq(why(parseSecureFile(concat(T, b(0)))), "malformed", "one trailing byte is malformed");
  eq(why(parseSecureFile(concat(T, T))), "malformed", "two notes glued together are malformed");
  for (const v of [0, 2, 255]) {
    const x = T.slice(); x[8] = v;
    eq(why(await decodeSecureNote(x, KEY)), "unsupported-version", `format version ${v} is unsupported`);
    eq(why(parseSecureFile(x.slice(0, 9))), "unsupported-version", `version ${v} is reported even when the rest is missing`);
  }
  eq(why(parseSecureFile(te.encode("hello world, a plain file"))), "not-stashsec", "a plain file isn't a secure note");
  eq(why(parseSecureFile(unhex(GOLDEN.hello.env))), "not-stashsec", "a .stashenc envelope isn't a secure note");
  eq(why(parseSecureFile(te.encode("STASHSEX-and-more"))), "not-stashsec", "a near-miss magic isn't");
  eq(why(parseSecureFile(te.encode("STASH"))), "truncated", "a file cut inside the magic is truncated");
  eq(why(parseSecureFile(te.encode("STASX"))), "not-stashsec", "a short file that isn't the magic isn't");
  eq(why(parseSecureFile(new Uint8Array(0))), "truncated", "an empty file is truncated");
}

// ---- lengths, caps and shapes, without decrypting ----
{
  const pt = parts(T);
  const P = pt.prefixBytes;
  eq(why(parseSecureFile(concat(P, u32(SECURE_MAX_HEADER_BYTES + 49)))), "oversized", "a header length over the cap is refused, even before the bytes are there");
  eq(why(parseSecureFile(concat(P, u32(pt.headerEnvelope.length), pt.headerEnvelope, u32(SECURE_MAX_BODY_BYTES + 49)))), "oversized", "a body length over the cap is refused");
  const huge = new Uint8Array(SECURE_MAX_FILE_BYTES + 1); huge.set(MAGIC);
  eq(why(parseSecureFile(huge)), "oversized", "a file over the file cap is refused");
  eq(why(parseSecureFile(concat(P, u32(47), new Uint8Array(47), u32(48), new Uint8Array(48)))), "malformed", "a part shorter than an envelope is malformed");
  eq(why(parseSecureFile(assemble(P, pt.bodyEnvelope.slice(0, 48), pt.bodyEnvelope))), "malformed", "a header whose plaintext isn't padded is malformed");
  const junkEnv = pt.headerEnvelope.slice(); junkEnv[9] = 2;            // an Argon2 envelope, not raw-key
  eq(why(parseSecureFile(assemble(P, junkEnv, pt.bodyEnvelope))), "malformed", "a part that isn't a raw-key envelope is malformed");
  const saveId = new Uint8Array(16);
  const rest = concat(u32(pt.headerEnvelope.length), pt.headerEnvelope, u32(pt.bodyEnvelope.length), pt.bodyEnvelope);
  const bad: Array<[string, Uint8Array]> = [
    ["note id length 0", concat(MAGIC, b(1, 0), b(8), te.encode("key00001"), saveId, u16(0), rest)],
    ["note id length 65", concat(MAGIC, b(1, 65), te.encode("a".repeat(65)), b(8), te.encode("key00001"), saveId, u16(0), rest)],
    ["uppercase note id", prefixOf({ noteId: "ABC123", keyId: "key00001", saveId })],
    ["key id length 0", concat(MAGIC, b(1, 6), te.encode("abc123"), b(0), saveId, u16(0), rest)],
    ["key id with a space", prefixOf({ noteId: "abc123", keyId: "key 0001", saveId })],
    ["extension cut short", prefixOf({ noteId: "abc123", keyId: "key00001", saveId, ext: b(0x01, 0x00) })],
    ["extension data past the area", prefixOf({ noteId: "abc123", keyId: "key00001", saveId, ext: b(0x01, 0x00, 0x09, 1, 2) })],
    ["duplicate extension", prefixOf({ noteId: "abc123", keyId: "key00001", saveId, ext: b(0x01, 0x00, 0x00, 0x01, 0x00, 0x00) })],
  ];
  for (const [label, bytes] of bad) eq(why(parseSecureFile(bytes)), "malformed", `${label} is malformed`);
}

// ---- extensions ----
{
  const kept = await encodeSecureNote({ ...note("ext001"), extensions: [{ type: 0x01, data: b(1, 2, 3) }] }, KEY);
  const r = await decodeSecureNote(kept, KEY);
  assert(r.ok && r.value.prefix.extensions.length === 1 && r.value.prefix.extensions[0].type === 1 && hex(r.value.prefix.extensions[0].data) === "010203",
    "an unknown non-critical extension is kept and ignored");
  const critical = await encodeSecureNote({ ...note("ext002"), extensions: [{ type: 0x81, data: b(9) }] }, KEY);
  const c = await decodeSecureNote(critical, KEY);
  assert(!c.ok && c.reason === "unsupported-feature" && c.prefix?.noteId === "ext002", "an unknown critical extension is refused, naming the note");
  assert((await throws(() => encodeSecureNote({ ...note("ext003"), extensions: [{ type: 1, data: b() }, { type: 1, data: b() }] }, KEY))) !== null, "the encoder refuses duplicate extensions");
  assert((await throws(() => encodeSecureNote({ ...note("ext004"), extensions: [{ type: 256, data: b() }] }, KEY))) !== null, "the encoder refuses an out-of-range type");
}

// ---- names, keys ----
{
  eq(why(await decodeSecureNote(T, KEY, { expectedNoteId: "trn002" })), "id-mismatch", "a file named for another note is id-mismatch");
  eq(why(await decodeSecureNote(T, KEY, { expectedNoteId: null })), "id-mismatch", "a file whose name isn't a note name is id-mismatch");
  eq(why(await decodeSecureNote(T, KEY, { expectedNoteId: undefined })), "ok", "no expected id skips the check");
  const mm = await decodeSecureNote(T, KEY, { expectedNoteId: "trn002" });
  assert(!mm.ok && mm.prefix?.noteId === "trn001", "id-mismatch still says which note is inside");

  const subtle = crypto.subtle as any;
  const realDecrypt = subtle.decrypt;
  let calls = 0;
  subtle.decrypt = (...args: unknown[]) => { calls++; return realDecrypt.apply(crypto.subtle, args); };
  let r: any;
  try { r = await decodeSecureNote(T, KEY_OTHER_ID); } finally { subtle.decrypt = realDecrypt; }
  eq(why(r), "other-key", "a note sealed with another key id is other-key (even when the key bytes would fit)");
  eq(calls, 0, "other-key never tries to decrypt");
  eq(why(await decodeSecureNote(T, KEY_WRONG_DEK)), "decrypt-failed", "the right key id with the wrong key bytes fails to decrypt");
  assert((await throws(() => decodeSecureNote(T, { keyId: "key00001", dek: new Uint8Array(31) }))) !== null, "a 31-byte key is a caller bug (throws)");
  assert((await throws(() => encodeSecureNote(note("k00001"), { keyId: "has space", dek: KEY.dek }))) !== null, "the encoder refuses a bad key id");
}

// ---- sealed parts that open but are wrong ----
{
  const saveId = new Uint8Array(16).fill(3);
  const p = prefixOf({ noteId: "abc123", keyId: KEY.keyId, saveId });
  const good = pad(JSON.stringify(hdr("abc123")));
  const cases: Array<[string, Uint8Array, Uint8Array, string]> = [
    ["header that isn't JSON", pad("not json"), te.encode("x"), "bad-header"],
    ["header missing fields", pad('{"v":1}'), te.encode("x"), "bad-header"],
    ["header for another note", pad(JSON.stringify(hdr("zzz999"))), te.encode("x"), "bad-header"],
    ["header fm owning a header key", pad(JSON.stringify(hdr("abc123", { fm: { parent: "x" } }))), te.encode("x"), "bad-header"],
    ["header that isn't UTF-8", concat(b(0xff, 0xfe), new Uint8Array(254).fill(0x20)), te.encode("x"), "bad-header"],
    ["body that isn't UTF-8", good, b(0xff, 0xfe, 0x41), "bad-body"],
  ];
  for (const [label, h, bd, reason] of cases) {
    eq(why(await decodeSecureNote(await craft({ p, headerPlain: h, bodyPlain: bd }), KEY)), reason, `${label}: ${reason}`);
  }
  eq(why(await decodeSecureNote(await craft({ p, headerPlain: good, bodyPlain: te.encode("ok") }), KEY)), "ok", "test setup: the hand-built note opens");
}

// ---- header validation ----
{
  eq(validateSecureHeader(hdr("abc123")), null, "a minimal header is valid");
  const bads: Array<[string, unknown]> = [
    ["null", null], ["array", []], ["v 2", { ...hdr("abc123"), v: 2 }],
    ["bad id", hdr("ABC")], ["parent is itself", hdr("abc123", { parent: "abc123" })],
    ["parent not an id", hdr("abc123", { parent: "Not An Id" })], ["position NaN", hdr("abc123", { position: NaN })],
    ["created empty", hdr("abc123", { created: "" })], ["modified a number", { ...hdr("abc123"), modified: 5 }],
    ["title missing", { ...hdr("abc123"), title: undefined }], ["tags not text", { ...hdr("abc123"), tags: [1] }],
    ["links missing", { ...hdr("abc123"), links: undefined }], ["fm an array", { ...hdr("abc123"), fm: [] }],
    ["fm owns id", hdr("abc123", { fm: { id: "x" } })], ["fm owns children", hdr("abc123", { fm: { children: [] } })],
    ["fm __proto__", { ...hdr("abc123"), fm: JSON.parse('{"__proto__": {"x": 1}}') }],
  ];
  for (const [label, h] of bads) {
    assert(validateSecureHeader(h) !== null, `header "${label}" is invalid`);
    if (h && typeof h === "object" && !Array.isArray(h)) {
      assert((await throws(() => encodeSecureNote({ header: h as SecureNoteHeader, body: "x" }, KEY))) !== null, `the encoder refuses header "${label}"`);
    }
  }
}

// =====================================================================
// C. The store: staged, verified writes and backup reads.
// =====================================================================

interface FakeOpts {
  failWrite?: (p: string, n: number) => boolean;      // throw on that write
  truncateWrite?: (p: string, n: number) => boolean;  // silently keep only half
  failRead?: (p: string) => boolean;
  noRename?: boolean;
  beforeWrite?: (p: string) => Promise<void>;
  sizes?: Record<string, number>;
}
/** In-memory binary adapter. Like Obsidian's, rename refuses an existing target. */
function fakeVault(files: Record<string, Uint8Array> = {}) {
  const fs = new Map<string, Uint8Array>(Object.entries(files).map(([k, v]) => [k, v.slice()]));
  const o: FakeOpts = {};
  const log: string[] = [];
  const writes = new Map<string, number>();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const adapter = {
    async exists(p: string) { await tick(); log.push(`exists ${p}`); return fs.has(p); },
    async stat(p: string) { await tick(); log.push(`stat ${p}`); return fs.has(p) ? { type: "file", size: o.sizes?.[p] ?? fs.get(p)!.length, ctime: 0, mtime: 0 } : null; },
    async readBinary(p: string) {
      await tick(); log.push(`readBinary ${p}`);
      if (o.failRead?.(p)) throw new Error("EIO");
      if (!fs.has(p)) throw new Error("ENOENT");
      return fs.get(p)!.slice().buffer;
    },
    async writeBinary(p: string, data: ArrayBuffer) {
      await tick();
      if (o.beforeWrite) await o.beforeWrite(p);
      const n = (writes.get(p) ?? 0) + 1;
      writes.set(p, n);
      log.push(`writeBinary ${p}`);
      if (o.failWrite?.(p, n)) throw new Error("EACCES");
      let u = new Uint8Array(data.slice(0));
      if (o.truncateWrite?.(p, n)) u = u.slice(0, Math.floor(u.length / 2));
      fs.set(p, u);
    },
    async rename(a: string, c: string) {
      await tick(); log.push(`rename ${a} ${c}`);
      if (o.noRename) throw new Error("rename not supported");
      if (!fs.has(a)) throw new Error("ENOENT");
      if (fs.has(c)) throw new Error("Destination file already exists!");
      fs.set(c, fs.get(a)!); fs.delete(a);
    },
    async remove(p: string) { await tick(); log.push(`remove ${p}`); fs.delete(p); },
  };
  return { app: { vault: { adapter } } as any, fs, o, log, writes };
}
const leftovers = (fs: Map<string, Uint8Array>) => [...fs.keys()].filter(isSecureNoteStagingFile);
const nextWrite = (v: ReturnType<typeof fakeVault>, p: string) => (v.writes.get(p) ?? 0) + 1;

const F = "Secure";
const P1 = `${F}/abc123.stashsec`;
const { tmp: T1, bak: B1 } = secureNoteStagingPaths(P1);
eq([T1, B1], ["Secure/.abc123.stashsec.tmp", "Secure/.abc123.stashsec.bak"], "staging names are hidden, next to the note");
assert(isSecureNoteStagingFile(T1) && isSecureNoteStagingFile(B1), "isSecureNoteStagingFile matches both");
for (const p of [P1, "Secure/.abc123.stashsec", "Secure/.ABC.stashsec.tmp", "Secure/abc123.stashsec.tmp", ".stashkey.tmp"]) {
  assert(!isSecureNoteStagingFile(p), `isSecureNoteStagingFile doesn't match ${p}`);
}
eq(secureNoteStagingPaths("abc123.stashsec"), { tmp: ".abc123.stashsec.tmp", bak: ".abc123.stashsec.bak" }, "staging names at the vault root");

// ---- new note, then overwrite ----
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  eq([s.notePath("Secure/", "abc123"), s.notePath("", "abc123")], [P1, "abc123.stashsec"], "notePath");
  const w = await s.write(F, KEY, note("abc123", "v1"));
  eq(w.path, P1, "write returns the note's path");
  eq(leftovers(v.fs), [], "a new note leaves no staging files");
  assert(v.log.includes(`rename ${T1} ${P1}`), "a new note is put in place by rename");
  const r = await s.read(P1, KEY);
  assert(r.ok && r.value.body === "v1" && !r.value.fromBackup && r.value.prefix.saveId === w.prefix.saveId, "it reads back");
  const h = await s.readHeader(P1, KEY);
  assert(h.ok && h.value.header.title === "Title of abc123", "its header reads back");
  const i = await s.inspect(P1);
  assert(i.ok && i.value.noteId === "abc123" && i.value.keyId === KEY.keyId, "inspect reads the prefix without a key");

  await s.write(F, KEY, note("abc123", "v2"));
  const r2 = await s.read(P1, KEY);
  assert(r2.ok && r2.value.body === "v2", "an overwrite reads back");
  assert(v.log.includes(`writeBinary ${P1}`), "an overwrite writes over the note (rename onto an existing file is refused)");
  assert(!v.log.includes(`remove ${P1}`), "the note itself is never removed");
  eq(leftovers(v.fs), [], "an overwrite leaves no staging files");
}

// ---- no rename at all ----
{
  const v = fakeVault();
  v.o.noRename = true;
  const s = new SecureNoteStore(v.app);
  await s.write(F, KEY, note("abc123", "v1"));
  await s.write(F, KEY, note("abc123", "v2"));
  const r = await s.read(P1, KEY);
  assert(r.ok && r.value.body === "v2", "an adapter without rename still saves");
  eq(leftovers(v.fs), [], "and leaves no staging files");
}

// ---- failures before the note is touched ----
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  await s.write(F, KEY, note("abc123", "good"));
  const before = hex(v.fs.get(P1)!);

  v.o.failWrite = (p) => p === T1;
  let msg = await throws(() => s.write(F, KEY, note("abc123", "new")));
  assert(!!msg && msg.includes("Nothing was changed"), "a failed stage says nothing changed");
  eq(hex(v.fs.get(P1)!), before, "a failed stage leaves the note as it was");
  eq(leftovers(v.fs), [], "a failed stage leaves no staging files");
  v.o.failWrite = undefined;

  v.o.truncateWrite = (p) => p === T1;
  msg = await throws(() => s.write(F, KEY, note("abc123", "new")));
  assert(!!msg && msg.includes("Nothing was changed"), "a truncated stage is caught");
  eq(hex(v.fs.get(P1)!), before, "a truncated stage leaves the note as it was");
  eq(leftovers(v.fs), [], "and no staging files");
  v.o.truncateWrite = undefined;

  v.o.failRead = (p) => p === P1;
  msg = await throws(() => s.write(F, KEY, note("abc123", "new")));
  assert(!!msg && msg.includes("Nothing was changed"), "an unreadable current note is never replaced");
  v.o.failRead = undefined;
  eq(hex(v.fs.get(P1)!), before, "the unreadable note is left alone");
  eq(leftovers(v.fs), [], "and no staging files");

  v.o.failWrite = (p) => p === B1;
  msg = await throws(() => s.write(F, KEY, note("abc123", "new")));
  assert(!!msg && msg.includes("Nothing was changed"), "a backup that can't be written stops the save");
  eq(hex(v.fs.get(P1)!), before, "the note is left alone");
  v.o.failWrite = undefined;

  v.o.truncateWrite = (p) => p === B1;
  msg = await throws(() => s.write(F, KEY, note("abc123", "new")));
  assert(!!msg && msg.includes("Nothing was changed"), "a truncated backup stops the save");
  eq(hex(v.fs.get(P1)!), before, "the note is left alone");
  v.o.truncateWrite = undefined;

  const bad = await throws(() => s.write(F, KEY, note("NOT VALID")));
  assert(bad !== null, "a write with an invalid id is refused");
}

// ---- failures while replacing the note ----
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  await s.write(F, KEY, note("abc123", "good"));
  const before = hex(v.fs.get(P1)!);

  let n = nextWrite(v, P1);
  v.o.truncateWrite = (p, k) => p === P1 && k === n;
  let msg = await throws(() => s.write(F, KEY, note("abc123", "new")));
  assert(!!msg && msg.includes("previous version was put back"), "a truncated final write is reported and undone");
  eq(hex(v.fs.get(P1)!), before, "the previous version is back, byte for byte");
  eq(leftovers(v.fs), [], "and the backup made for this save is gone");
  v.o.truncateWrite = undefined;

  n = nextWrite(v, P1);
  v.o.failWrite = (p, k) => p === P1 && k === n;
  msg = await throws(() => s.write(F, KEY, note("abc123", "new")));
  assert(!!msg && msg.includes("previous version was put back"), "a failed final write is reported");
  eq(hex(v.fs.get(P1)!), before, "the previous version is still there");
  v.o.failWrite = undefined;

  // The restore itself fails: the backup stays for the next read.
  n = nextWrite(v, P1);
  v.o.truncateWrite = (p, k) => p === P1 && k >= n;
  msg = await throws(() => s.write(F, KEY, note("abc123", "new")));
  v.o.truncateWrite = undefined;
  assert(!!msg && msg.includes("hidden backup"), "when even the restore fails, the error points at the backup");
  eq(hex(v.fs.get(B1)!), before, "the backup holds the previous version");
  const r = await s.read(P1, KEY);
  assert(r.ok && r.value.body === "good" && r.value.fromBackup, "and the next read shows it, marked as from the backup");

  const v2 = fakeVault();
  v2.o.noRename = true;
  v2.o.truncateWrite = (p) => p === P1;
  const s2 = new SecureNoteStore(v2.app);
  msg = await throws(() => s2.write(F, KEY, note("abc123", "brand new")));
  assert(!!msg && msg.includes("new note"), "a new note that didn't land is reported");
  assert(!v2.fs.has(P1), "and no broken file is left behind");
  eq(leftovers(v2.fs), [], "nor staging files");
}

// ---- reads that fall back to the backup, and ones that must not ----
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  await s.write(F, KEY, note("abc123", "kept"));
  const good = v.fs.get(P1)!.slice();
  v.fs.set(B1, good.slice());                       // as if a save was interrupted
  v.fs.set(P1, good.slice(0, 40));
  let r = await s.read(P1, KEY);
  assert(r.ok && r.value.body === "kept" && r.value.fromBackup, "a damaged note reads from its backup, and says so");
  const h = await s.readHeader(P1, KEY);
  assert(h.ok && h.value.fromBackup, "so does its header");

  v.o.failRead = (p) => p === P1;
  v.fs.set(P1, good.slice());
  r = await s.read(P1, KEY);
  assert(r.ok && r.value.fromBackup, "a note that can't be read falls back too");
  v.o.failRead = undefined;

  v.fs.set(P1, await encodeSecureNote(note("abc123", "other key"), KEY_OTHER_ID));
  eq(why(await s.read(P1, KEY)), "other-key", "a note sealed with another key never falls back");
  const newer = (await encodeSecureNote(note("abc123"), KEY)).slice(); newer[8] = 2;
  v.fs.set(P1, newer);
  eq(why(await s.read(P1, KEY)), "unsupported-version", "a newer format never falls back");
  v.fs.delete(P1);
  eq(why(await s.read(P1, KEY)), "missing", "a missing note never comes back from a backup");
  v.fs.set(P1, good.slice());
  v.o.failRead = (p) => { if (p === P1) { v.fs.delete(P1); return true; } return false; };
  eq(why(await s.read(P1, KEY)), "missing", "nor does one deleted between the exists check and the read");
  v.o.failRead = undefined;

  v.fs.set(P1, good.slice(0, 40));
  v.fs.set(B1, await encodeSecureNote(note("zzz999"), KEY));
  eq(why(await s.read(P1, KEY)), "truncated", "a backup holding another note isn't used");

  v.fs.set(`${F}/abc123 (1).stashsec`, good.slice());
  const cc = await s.read(`${F}/abc123 (1).stashsec`, KEY);
  assert(!cc.ok && cc.reason === "id-mismatch" && cc.prefix?.noteId === "abc123", "a conflict copy is id-mismatch, naming the note inside");
  const ci = await s.inspect(`${F}/abc123 (1).stashsec`);
  assert(!ci.ok && ci.reason === "id-mismatch", "inspect says so too");
}

// ---- oversized files are never read ----
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  await s.write(F, KEY, note("abc123"));
  v.o.sizes = { [P1]: SECURE_MAX_FILE_BYTES + 1 };
  v.log.length = 0;
  eq(why(await s.read(P1, KEY)), "oversized", "an oversized note is refused");
  eq(why(await s.inspect(P1)), "oversized", "inspect refuses it too");
  const before = hex(v.fs.get(P1)!);
  const msg = await throws(() => s.write(F, KEY, note("abc123", "new")));
  assert(!!msg && msg.includes("too big") && msg.includes("Nothing was changed"), "a save over an oversized file is refused");
  eq(hex(v.fs.get(P1)!), before, "and leaves it alone");
  eq(leftovers(v.fs), [], "with no staging files");
  assert(!v.log.includes(`readBinary ${P1}`), "without ever reading it");
}

// ---- a damaged note doesn't replace a good backup ----
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  await s.write(F, KEY, note("abc123", "last good"));
  const good = v.fs.get(P1)!.slice();
  v.fs.set(B1, good.slice());
  v.fs.set(P1, good.slice(0, 40));                  // damaged by an interrupted save
  const n = nextWrite(v, P1);
  v.o.truncateWrite = (p, k) => p === P1 && k === n;
  await throws(() => s.write(F, KEY, note("abc123", "new")));
  v.o.truncateWrite = undefined;
  assert(v.fs.has(B1) && hex(v.fs.get(B1)!) === hex(good), "the good backup is kept, not replaced by the damaged note");
  const r = await s.read(P1, KEY);
  assert(r.ok && r.value.body === "last good" && r.value.fromBackup, "and still answers reads");
  await s.write(F, KEY, note("abc123", "fixed"));
  const r2 = await s.read(P1, KEY);
  assert(r2.ok && r2.value.body === "fixed" && !r2.value.fromBackup, "a later good save replaces the damaged note");
  eq(leftovers(v.fs), [], "and tidies the backup");
}

// ---- a note that parses but won't open doesn't replace a good backup either ----
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  await s.write(F, KEY, note("abc123", "last good"));
  const good = v.fs.get(P1)!.slice();
  const damaged = good.slice(); damaged[damaged.length - 20] ^= 0xff;   // same length, bad ciphertext
  eq(why(parseSecureFile(damaged)), "ok", "test setup: the damaged note still parses");
  v.fs.set(B1, good.slice());
  v.fs.set(P1, damaged);
  const before = await s.read(P1, KEY);
  assert(before.ok && before.value.body === "last good" && before.value.fromBackup, "test setup: reads come from the backup");
  const n = nextWrite(v, P1);
  v.o.truncateWrite = (p, k) => p === P1 && k === n;
  await throws(() => s.write(F, KEY, note("abc123", "new")));
  v.o.truncateWrite = undefined;
  assert(v.fs.has(B1) && hex(v.fs.get(B1)!) === hex(good), "a note that won't open never replaces a good backup");
  const after = await s.read(P1, KEY);
  assert(after.ok && after.value.body === "last good", "and the last good version still reads");
}

// ---- saves land in the order they were asked for ----
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  const w1 = s.write(F, KEY, note("abc123", "LONG-OLDER ".repeat(400_000)));   // ~4.4 MB, slow to seal
  const w2 = s.write(F, KEY, note("abc123", "SHORT-NEWER"));
  await Promise.all([w1, w2]);
  const r = await s.read(P1, KEY);
  assert(r.ok && r.value.body === "SHORT-NEWER", "a later save of the same note wins even when an earlier one is slower to seal");
}

// ---- overlapping saves of one note don't interleave ----
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  await s.write(F, KEY, note("abc123", "v0"));
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let firstHeld = false;
  v.o.beforeWrite = async (p) => { if (p === T1 && !firstHeld) { firstHeld = true; await gate; } };
  const w1 = s.write(F, KEY, note("abc123", "from-first"));
  for (let i = 0; i < 500 && !firstHeld; i++) await new Promise((r) => setTimeout(r, 1));
  assert(firstHeld, "test setup: the first save is held at its stage");
  const w2 = s.write(F, KEY, note("abc123", "from-second"));
  await Promise.race([w2.then(() => undefined, () => undefined), new Promise((r) => setTimeout(r, 150))]);
  release();
  const settled = await Promise.allSettled([w1, w2]);
  eq(settled.map((x) => x.status), ["fulfilled", "fulfilled"], "both overlapping saves succeed");
  const r = await s.read(P1, KEY);
  assert(r.ok && r.value.body === "from-second", "the save that started last is the one on disk");
  eq(leftovers(v.fs), [], "and no staging files are left");

  // Different notes don't wait on each other.
  const both = await Promise.all([s.write(F, KEY, note("abc123", "a")), s.write(F, KEY, note("def456", "d"))]);
  eq(both.map((x) => x.path), [P1, `${F}/def456.stashsec`], "saves of two different notes both land");
}

// ---- 0.648.0 (blind review G1): a save that names the version it replaces ----
{
  const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
    try { await fn(); return "ok"; } catch (e) { return String((e as { code?: unknown }).code ?? "error"); }
  };
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  const w1 = await s.write(F, KEY, note("abc123", "mine v1"));
  // Another device's save lands (this side hasn't read it).
  const theirs = await encodeSecureNote(note("abc123", "theirs"), KEY);
  v.fs.set(P1, theirs.slice());
  eq(await codeOf(() => s.write(F, KEY, { ...note("abc123", "mine v2"), expectSaveId: w1.prefix.saveId })), "conflict",
    "a save expecting the version it read is refused when another one is there");
  eq(hex(v.fs.get(P1)!), hex(theirs), "their version is left as it was");
  eq(leftovers(v.fs), [], "with no staging file or backup left");
  const there = await s.inspect(P1);
  assert(there.ok, "test setup: their file inspects");
  const w2 = await s.write(F, KEY, { ...note("abc123", "mine v2"), expectSaveId: there.ok ? there.value.saveId : "" });
  const r2 = await s.read(P1, KEY);
  assert(r2.ok && r2.value.body === "mine v2" && r2.value.prefix.saveId === w2.prefix.saveId, "expecting the version that IS there saves");
  // No expectation (an overwrite the person chose) writes over anything.
  v.fs.set(P1, theirs.slice());
  eq(await codeOf(() => s.write(F, KEY, note("abc123", "forced"))), "ok", "without expectSaveId nothing is checked");
  const r3 = await s.read(P1, KEY);
  assert(r3.ok && r3.value.body === "forced", "the forced save is on disk");
  // A new note (expects none) never goes over a file already there.
  const before = hex(v.fs.get(P1)!);
  eq(await codeOf(() => s.write(F, KEY, { ...note("abc123", "brand new"), expectSaveId: null })), "conflict", "a new note refuses an existing file");
  eq(hex(v.fs.get(P1)!), before, "which is left alone");
  eq(await codeOf(() => s.write(F, KEY, { ...note("def456", "brand new"), expectSaveId: null })), "ok", "and saves where nothing is");
  // Round 2 (e): a save landing from another device AFTER the version check
  // (while the backup is written) is still not replaced.
  {
    const cur = await s.inspect(P1);
    assert(cur.ok, "test setup: the note inspects");
    const theirs2 = await encodeSecureNote(note("abc123", "theirs, late"), KEY);
    const read0 = v.fs.get(P1)!.slice();
    const ad = v.app.vault.adapter; const wb = ad.writeBinary;
    ad.writeBinary = async (p: string, d: ArrayBuffer) => { await wb.call(ad, p, d); if (p.endsWith(".bak") || p.includes(".bak")) { ad.writeBinary = wb; v.fs.set(P1, theirs2.slice()); } };
    eq(await codeOf(() => s.write(F, KEY, { ...note("abc123", "mine v3"), expectSaveId: cur.ok ? cur.value.saveId : "" })), "conflict",
      "a version landing while the backup is written is refused");
    ad.writeBinary = wb;
    eq(hex(v.fs.get(P1)!), hex(theirs2), "and theirs is left as it was");
    // Confirming round 2 (e): theirs is whole, so the backup of the version
    // read is superseded and goes (kept, it would answer for a later damaged
    // version of theirs). Kept while theirs is damaged: secure-stale-backup.test.ts.
    eq(leftovers(v.fs), [], "with no staging file left, and no backup (theirs is whole)");
    void read0;
    // Fix review: deleted in that window is refused as gone.
    const cur2 = await s.inspect(P1);
    ad.writeBinary = async (p: string, d: ArrayBuffer) => { await wb.call(ad, p, d); if (p.includes(".bak")) { ad.writeBinary = wb; v.fs.delete(P1); } };
    eq(await codeOf(() => s.write(F, KEY, { ...note("abc123", "mine v4"), expectSaveId: cur2.ok ? cur2.value.saveId : "" })), "gone",
      "a note deleted while the backup is written is refused as gone");
    ad.writeBinary = wb;
    assert(!v.fs.has(P1), "and not written back");
    eq(leftovers(v.fs), [B1], "with no staging file left; the backup is kept (gone)");
    v.fs.delete(B1);
    // Fix review 2: deleted between the re-check's stat and its read: gone.
    v.fs.set(P1, theirs2.slice());
    const cur3 = await s.inspect(P1);
    const rb = ad.readBinary; let armed = false;
    ad.writeBinary = async (p: string, d: ArrayBuffer) => { await wb.call(ad, p, d); if (p.includes(".bak")) { ad.writeBinary = wb; armed = true; } };
    ad.readBinary = async (p: string) => { if (armed && p === P1) { armed = false; v.fs.delete(P1); throw new Error("ENOENT: no such file"); } return rb.call(ad, p); };
    eq(await codeOf(() => s.write(F, KEY, { ...note("abc123", "mine v5"), expectSaveId: cur3.ok ? cur3.value.saveId : "" })), "gone",
      "deleted between the re-check's size check and its read: refused as gone");
    ad.readBinary = rb; ad.writeBinary = wb;
    assert(!v.fs.has(P1), "and not written back (stat-to-read window)");
    v.fs.delete(B1);
    v.fs.set(P1, theirs2.slice());
  }
  // Gone since it was read: refused, never brought back.
  v.fs.delete(P1);
  eq(await codeOf(() => s.write(F, KEY, { ...note("abc123", "back?"), expectSaveId: w2.prefix.saveId })), "gone", "a note deleted since it was read is refused as gone");
  assert(!v.fs.has(P1), "and not written back");
  eq(leftovers(v.fs), [], "nothing left over");
}
// A damaged note read from its backup: the save expecting the backup's
// version goes through (that repair is the point of the backup).
{
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  await s.write(F, KEY, note("abc123", "kept"));
  const good = v.fs.get(P1)!.slice();
  await s.write(F, KEY, note("abc123", "later"));
  const later = v.fs.get(P1)!.slice();
  later[later.length - 1] ^= 0xff;                       // damaged ciphertext, prefix intact (its own save id)
  v.fs.set(P1, later);
  v.fs.set(B1, good.slice());
  const r = await s.read(P1, KEY);
  assert(r.ok && r.value.fromBackup && r.value.body === "kept", "test setup: the read answers from the backup");
  const w = await s.write(F, KEY, { ...note("abc123", "repaired"), expectSaveId: r.ok ? r.value.prefix.saveId : "" });
  const r2 = await s.read(P1, KEY);
  assert(r2.ok && !r2.value.fromBackup && r2.value.body === "repaired" && r2.value.prefix.saveId === w.prefix.saveId, "a save expecting the backup's version repairs the note");
  // The same damage with no backup to vouch for that version: refused.
  v.fs.set(P1, later.slice());
  v.fs.delete(B1);
  let code = "ok";
  try { await s.write(F, KEY, { ...note("abc123", "x"), expectSaveId: r.ok ? r.value.prefix.saveId : "" }); } catch (e) { code = String((e as { code?: unknown }).code); }
  eq(code, "conflict", "without that backup, the damaged file is another version: refused");
}
// Confirming round of pair (e): a backup left by an interrupted save, and
// another device's version on top that this device can't open (a key it
// doesn't have yet, a newer format). That file isn't damaged: reads never
// answer it from the backup. A save expecting the backup's version used to go
// through and replace theirs, keeping no copy. Now it's refused; and an
// Overwrite (no version check) keeps theirs as the backup.
for (const kind of ["other key", "newer format"]) {
  const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
    try { await fn(); return "ok"; } catch (e) { return String((e as { code?: unknown }).code ?? "error"); }
  };
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  const w1 = await s.write(F, KEY, note("abc123", "mine v1"));
  v.fs.set(B1, v.fs.get(P1)!.slice());                   // the interrupted save's backup of v1
  let theirs = await encodeSecureNote(note("abc123", "THEIRS"), kind === "other key" ? { keyId: "key00009", dek: new Uint8Array(32).fill(7) } : KEY);
  if (kind === "newer format") { theirs = theirs.slice(); theirs[8] = 2; }
  v.fs.set(P1, theirs.slice());
  const r = await s.read(P1, KEY);
  eq(r.ok ? "read" : r.reason, kind === "other key" ? "other-key" : "unsupported-version", `${kind}: test setup: why this device can't read their version`);
  eq(await codeOf(() => s.write(F, KEY, { ...note("abc123", "mine v2"), expectSaveId: w1.prefix.saveId })), "conflict",
    `${kind}: a save expecting the version before theirs is refused`);
  eq(hex(v.fs.get(P1)!), hex(theirs), `${kind}: their version is still in place`);
  // An Overwrite (no version check) whose replace fails, and the put-back
  // too: the backup it leaves is THEIR version (the one it was replacing), not
  // the older one of ours.
  v.o.noRename = true;
  // 0.661.0: the write breaks off partway. (One that never touched the file
  // leaves their version there, and no backup is needed.)
  v.o.truncateWrite = (p) => p === P1;
  eq(await codeOf(() => s.write(F, KEY, note("abc123", "overwrite"))), "error", `${kind}: test setup: the Overwrite fails`);
  eq(hex(v.fs.get(B1) ?? new Uint8Array(0)), hex(theirs), `${kind}: and the backup it leaves is their version`);
  v.o.noRename = false; v.o.truncateWrite = undefined;
  eq(await codeOf(() => s.write(F, KEY, note("abc123", "overwrite"))), "ok", `${kind}: an Overwrite that works goes through`);
}
// Confirming round of pair (e): another device's whole version landing right
// after this save's replace, before its read-back. The old bytes used to be
// written back over theirs. Theirs now stays and the save is refused as
// changed elsewhere. Confirming round 2 (e): their version is whole, so the
// backup of the version replaced is superseded and goes.
{
  const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
    try { await fn(); return "ok"; } catch (e) { return String((e as { code?: unknown }).code ?? "error"); }
  };
  const v = fakeVault();
  const s = new SecureNoteStore(v.app);
  const w1 = await s.write(F, KEY, note("abc123", "mine v1"));
  const mine1 = v.fs.get(P1)!.slice();
  const theirs = await encodeSecureNote(note("abc123", "THEIRS"), KEY);
  let landed = false;
  // (Like Obsidian's, the fake's rename refuses an existing file, so the new
  // bytes go in with a plain write.)
  const realWrite = v.app.vault.adapter.writeBinary;
  v.app.vault.adapter.writeBinary = async (p: string, d: ArrayBuffer) => {
    await realWrite(p, d);
    if (p === P1 && !landed) { landed = true; v.fs.set(P1, theirs.slice()); }
  };
  eq(await codeOf(() => s.write(F, KEY, { ...note("abc123", "mine v2"), expectSaveId: w1.prefix.saveId })), "conflict",
    "a save overtaken right after its replace is refused as changed elsewhere");
  assert(landed, "test setup: their version landed after the replace");
  eq(hex(v.fs.get(P1)!), hex(theirs), "their version stays in place");
  assert(!v.fs.has(B1), "the backup of the version replaced, superseded by their whole version, goes");
  // A damaged write of ours (same save id, bytes wrong) is still put back.
  v.app.vault.adapter.writeBinary = realWrite;
  v.fs.delete(B1);
  v.fs.set(P1, mine1.slice());
  const nth = nextWrite(v, P1);
  v.o.truncateWrite = (p, n) => p === P1 && n === nth;     // only the save's own write
  v.o.noRename = true;
  eq(await codeOf(() => s.write(F, KEY, note("abc123", "mine v3"))), "error", "a write of ours that lands damaged fails");
  eq(hex(v.fs.get(P1)!), hex(mine1), "and the previous version is put back, as before");
  v.o.truncateWrite = undefined; v.o.noRename = false;
}
