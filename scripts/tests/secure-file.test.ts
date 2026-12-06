// Run via `node scripts/tests/run.mjs`.
// 0.630.0: secure folders step 6 — attached files: the `.stashatt` format
// (src/secure-file-format.ts), its store (src/secure-file-store.ts), the
// header's `files` (src/secure-note-format.ts) and file patches
// (src/secure-header-patch.ts).
import {
  SECURE_FILE_EXT, SECURE_FILE_MAX_BYTES, SECURE_FILES_DIR, cleanSecureFileName, cleanSecureFileType,
  decodeSecureFile, encodeSecureFile, inspectSecureFile, isSecureFileId, isSecureFilePath, newSecureFileId,
  secureFileIdFromPath, secureFileName, secureFilePath, secureFileTooBigMessage, secureFileTrashPath,
  validateSecureFileRef, validateSecureFileRefs,
  type SecureFileInfo,
} from "../../src/secure-file-format";
import { SecureFileStore, isSecureFileStagingFile, secureFileStagingPath } from "../../src/secure-file-store";
import { encodeSecureNote, decodeSecureNote, validateSecureHeader, SECURE_HEADER_OWNED_KEYS, type SecureKey, type SecureNoteHeader } from "../../src/secure-note-format";
import { applyHeaderPatch, isEmptyPatch } from "../../src/secure-header-patch";
import { ROOT_ID } from "../../src/types";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const why = (r: any): string => (r.ok ? "ok" : r.reason);
async function throws(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e) { return (e as Error).message; }
}
const te = new TextEncoder();
const td = new TextDecoder();

const KEY: SecureKey = { keyId: "k-one", dek: new Uint8Array(32).fill(7) };
const OTHER: SecureKey = { keyId: "k-two", dek: new Uint8Array(32).fill(9) };
const SAME_ID_OTHER_DEK: SecureKey = { keyId: "k-one", dek: new Uint8Array(32).fill(8) };

function info(id: string, data: Uint8Array, name = "photo.png", type = "image/png"): SecureFileInfo {
  return { v: 1, id, name, type, size: data.length, created: "2026-12-01T10:00:00.000Z" };
}

// ---- ids, names, paths ----
{
  const id = newSecureFileId();
  assert(/^[0-9a-f]{32}$/.test(id) && isSecureFileId(id), "a new file id is 32 hex characters and a valid id");
  assert(newSecureFileId() !== id, "file ids are random");
  eq(secureFileName("abc"), `abc.${SECURE_FILE_EXT}`, "file name is <id>.stashatt");
  eq(SECURE_FILE_EXT, "stashatt", "the extension");
  eq(SECURE_FILES_DIR, "_attachments", "files live in the reserved _attachments folder");
  eq(secureFilePath("Secure/", "abc"), "Secure/_attachments/abc.stashatt", "file path (trailing slash trimmed)");
  eq(secureFilePath("", "abc"), "_attachments/abc.stashatt", "file path at the vault root");
  eq(secureFileTrashPath("A/Secure", "abc", "_trash"), "A/Secure/_trash/abc.stashatt", "trash path");
  eq(secureFileIdFromPath("S/_attachments/abc.stashatt"), "abc", "id from path");
  eq(secureFileIdFromPath("S/_attachments/abc (1).stashatt"), null, "a conflict copy's name isn't an id");
  eq(secureFileIdFromPath("S/abc.stashsec"), null, "a note isn't a file");
  assert(isSecureFilePath("x/y.stashatt") && !isSecureFilePath("x/y.stashsec"), "isSecureFilePath");
}
{
  eq(cleanSecureFileName("../../etc/passwd"), "passwd", "only the last path segment is kept");
  eq(cleanSecureFileName("C:\\Users\\x\\report.pdf"), "report.pdf", "Windows separators too");
  eq(cleanSecureFileName("evil\u202Egnp.exe"), "evilgnp.exe", "bidi overrides are removed");
  eq(cleanSecureFileName("a\u0000b\u0007c\u0085d.txt"), "abcd.txt", "control characters are removed");
  eq(cleanSecureFileName(""), "file", "an empty name becomes 'file'");
  eq(cleanSecureFileName(undefined), "file", "a missing name becomes 'file'");
  eq(cleanSecureFileName("   "), "file", "a blank name becomes 'file'");
  const long = "😀".repeat(300);
  eq(Array.from(cleanSecureFileName(long)).length, 255, "a long name is cut to 255 whole characters");
  eq(cleanSecureFileType("Image/PNG"), "image/png", "types are lowercased");
  eq(cleanSecureFileType("not a type"), "", "a junk type is dropped");
  eq(cleanSecureFileType("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "a long real type is kept");
  eq(cleanSecureFileType(undefined), "", "no type");
}
{
  const ok = { id: "abc", name: "a.png", type: "image/png", size: 3 };
  eq(validateSecureFileRef(ok), null, "a valid ref");
  assert(validateSecureFileRef({ ...ok, id: "ABC" }) !== null, "an id with capitals is refused");
  assert(validateSecureFileRef({ ...ok, name: "" }) !== null, "an empty name is refused");
  assert(validateSecureFileRef({ ...ok, size: -1 }) !== null, "a negative size is refused");
  assert(validateSecureFileRef({ ...ok, size: 1.5 }) !== null, "a fractional size is refused");
  assert(validateSecureFileRef({ ...ok, size: SECURE_FILE_MAX_BYTES + 1 }) !== null, "a size over the cap is refused");
  assert(validateSecureFileRef(null) !== null && validateSecureFileRef([ok]) !== null, "not an object");
  eq(validateSecureFileRefs([ok, { ...ok, id: "def" }]), null, "a valid list");
  assert(validateSecureFileRefs([ok, ok]) !== null, "a list with the same file twice is refused");
  assert(validateSecureFileRefs("x") !== null, "not a list");
  assert(secureFileTooBigMessage().includes("100 MB"), "the too-big message names the cap");
}

// ---- format: round trip, tamper, wrong key, wrong name ----
{
  const data = new Uint8Array(5000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 31) & 0xff;
  const inf = info("f1", data);
  const bytes = await encodeSecureFile(inf, data, KEY);
  const r = await decodeSecureFile(bytes, KEY, { expectedFileId: "f1" });
  assert(r.ok, `round trip opens (${why(r)})`);
  if (r.ok) {
    eq([r.value.info.name, r.value.info.type, r.value.info.size, r.value.info.id], ["photo.png", "image/png", 5000, "f1"], "info round trips");
    assert(r.value.data.length === data.length && r.value.data.every((x, i) => x === data[i]), "bytes round trip");
    eq(r.value.prefix.keyId, "k-one", "prefix key id");
  }
  // Nothing about the file's name or type is readable without the key.
  const asText = td.decode(bytes);
  assert(!asText.includes("photo") && !asText.includes("image/png"), "name and type aren't in the clear");
  const p = inspectSecureFile(bytes);
  assert(p.ok && p.value.fileId === "f1" && p.value.keyId === "k-one" && /^[0-9a-f]{32}$/.test(p.value.saveId), "inspect reads the prefix without a key");

  const again = await encodeSecureFile(inf, data, KEY);
  assert(inspectSecureFile(again).ok && (inspectSecureFile(again) as any).value.saveId !== (p as any).value.saveId, "every write has a new save id");

  eq(why(await decodeSecureFile(bytes, OTHER)), "other-key", "another key id is told apart without decrypting");
  eq(why(await decodeSecureFile(bytes, SAME_ID_OTHER_DEK)), "decrypt-failed", "the right key id but wrong key fails to open");
  eq(why(await decodeSecureFile(bytes, KEY, { expectedFileId: "f2" })), "id-mismatch", "a renamed file is told apart");
  eq(why(await decodeSecureFile(bytes, KEY, { expectedFileId: null })), "id-mismatch", "a conflict copy's name is told apart");
  // Flip one byte in each region.
  for (const at of [12, bytes.length - 20, 80]) {
    const t = bytes.slice(); t[at] ^= 1;
    assert(!(await decodeSecureFile(t, KEY)).ok, `a flipped byte at ${at} is refused`);
  }
  // Trailing bytes and truncation.
  const longer = new Uint8Array(bytes.length + 1); longer.set(bytes);
  eq(why(await decodeSecureFile(longer, KEY)), "malformed", "trailing bytes are refused");
  eq(why(await decodeSecureFile(bytes.slice(0, bytes.length - 1), KEY)), "truncated", "a cut-short file is refused");
  eq(why(await decodeSecureFile(bytes.slice(0, 4), KEY)), "truncated", "a file ending in the magic");
  eq(why(await decodeSecureFile(te.encode("hello, not a file"), KEY)), "not-stashsec", "not a secure file");
  const v2 = bytes.slice(); v2[8] = 2;
  eq(why(await decodeSecureFile(v2, KEY)), "unsupported-version", "a newer format version");
  // A note is not a file and a file is not a note.
  const hd: SecureNoteHeader = { v: 1, id: "f1", parent: ROOT_ID, created: "x", title: "t", tags: [], links: [], attachments: [], fm: {} };
  const noteBytes = await encodeSecureNote({ header: hd, body: "b" }, KEY);
  eq(why(await decodeSecureFile(noteBytes, KEY)), "not-stashsec", "a .stashsec note isn't opened as a file");
  eq(why(await decodeSecureNote(bytes, KEY)), "not-stashsec", "a .stashatt file isn't opened as a note");
}
{
  // Parts can't be swapped between two files.
  const d1 = te.encode("one"), d2 = te.encode("two");
  const a = await encodeSecureFile(info("same", d1), d1, KEY);
  const c = await encodeSecureFile(info("same", d2), d2, KEY);
  // Same id, same key: the prefixes differ only by the save id. Splice a's
  // prefix onto c's parts.
  const plen = 8 + 1 + 1 + 4 + 1 + 5 + 16;
  const spliced = new Uint8Array(c.length);
  spliced.set(a.slice(0, plen)); spliced.set(c.slice(plen), plen);
  eq(why(await decodeSecureFile(spliced, KEY)), "decrypt-failed", "another save's parts don't open under this prefix");
}
{
  // Empty file, and a file at exactly the cap's edge (size check only, no 100 MB in tests).
  const empty = new Uint8Array(0);
  const e = await encodeSecureFile(info("e0", empty, "empty.txt", ""), empty, KEY);
  const r = await decodeSecureFile(e, KEY);
  assert(r.ok && r.value.data.length === 0 && r.value.info.type === "", "an empty file round trips");
  assert((await throws(() => encodeSecureFile({ ...info("x1", empty), size: 3 }, empty, KEY)))?.includes("size") ?? false, "a size that doesn't match is refused");
  assert((await throws(() => encodeSecureFile(info("BAD", empty), empty, KEY))) !== null, "a bad id is refused");
  assert((await throws(() => encodeSecureFile(info("x2", empty), empty, { keyId: "k", dek: new Uint8Array(3) }))) !== null, "a bad key is refused");
  assert((await throws(() => encodeSecureFile({ ...info("x3", empty), name: "" }, empty, KEY))) !== null, "an empty name is refused");
}

// ---- header `files` ----
{
  const base: SecureNoteHeader = { v: 1, id: "n1", parent: ROOT_ID, created: "c", title: "t", tags: [], links: [], attachments: [], fm: {} };
  eq(validateSecureHeader(base), null, "a header without files is still valid (notes before 0.630.0)");
  eq(validateSecureHeader({ ...base, files: [{ id: "f1", name: "a.png", type: "image/png", size: 1 }], attachments: ["f1"] }), null, "a header with files");
  assert(validateSecureHeader({ ...base, files: [{ id: "f1", name: "", type: "", size: 1 }] }) !== null, "a bad file entry makes the header invalid");
  assert(validateSecureHeader({ ...base, files: "x" }) !== null, "files must be a list");
  assert(SECURE_HEADER_OWNED_KEYS.includes("files"), "fm can't carry 'files'");
  assert(validateSecureHeader({ ...base, fm: { files: [] } }) !== null, "a header whose fm carries files is refused");
  // A header with files round trips through a sealed note.
  const withFiles = { ...base, files: [{ id: "f1", name: "a.png", type: "image/png", size: 1 }], attachments: ["f1"] };
  const nb = await encodeSecureNote({ header: withFiles, body: "x" }, KEY);
  const nr = await decodeSecureNote(nb, KEY);
  assert(nr.ok && JSON.stringify(nr.value.header.files) === JSON.stringify(withFiles.files), "files round trip in the sealed header");
}

// ---- patches ----
{
  const f = (id: string, name = `${id}.png`) => ({ id, name, type: "image/png", size: 10 });
  const base: SecureNoteHeader = { v: 1, id: "n1", parent: ROOT_ID, created: "c", title: "t", tags: [], links: [], attachments: [], fm: {} };
  assert(isEmptyPatch({ filesAdd: [], filesRemove: [] }), "empty file lists change nothing");
  assert(!isEmptyPatch({ filesAdd: [f("a")] }) && !isEmptyPatch({ filesRemove: ["a"] }), "a file patch isn't empty");
  const add = applyHeaderPatch(base, { filesAdd: [f("a"), f("b")] });
  assert(add.changed, "adding files changes the header");
  eq(add.next.files?.map((x) => x.id), ["a", "b"], "files are added in order");
  eq(add.next.attachments, ["a", "b"], "attachments follow files");
  eq(add.inverse, { filesRemove: ["a", "b"] }, "the inverse removes what was added");
  eq(base.files, undefined, "the input header isn't changed");
  const again = applyHeaderPatch(add.next, { filesAdd: [f("a")] });
  assert(!again.changed, "adding a file that's already there changes nothing");
  const rm = applyHeaderPatch(add.next, { filesRemove: ["a", "zz"] });
  eq(rm.next.files?.map((x) => x.id), ["b"], "a file is removed by id; an unknown id is ignored");
  eq(rm.next.attachments, ["b"], "attachments follow");
  eq(rm.inverse, { filesAdd: [f("a")] }, "the inverse puts the removed file back (whole entry)");
  const back = applyHeaderPatch(rm.next, rm.inverse);
  eq(back.next.files?.map((x) => x.id), ["b", "a"], "undo of a remove puts the file back (at the end)");
  const none = applyHeaderPatch(add.next, { filesRemove: ["a", "b"] });
  eq(none.next.files, undefined, "removing every file removes `files`");
  eq(none.next.attachments, [], "and empties attachments");
  eq(validateSecureHeader(none.next), null, "the result is a valid header");
  assert((() => { try { applyHeaderPatch(base, { filesAdd: [{ id: "BAD", name: "x", type: "", size: 1 }] }); return false; } catch { return true; } })(),
    "a bad file entry is refused");
  // Mixed with other fields.
  const mix = applyHeaderPatch(base, { filesAdd: [f("c")], tagsAdd: ["x"] });
  eq([mix.next.files?.map((x) => x.id), mix.next.tags], [["c"], ["x"]], "files and tags in one patch");
  eq(mix.inverse, { tagsRemove: ["x"], filesRemove: ["c"] }, "both in the inverse");
}

// ---- store ----
interface FakeOpts {
  failWrite?: (p: string) => boolean; truncateWrite?: (p: string) => boolean; noRename?: boolean; failCreateFolder?: boolean;
  /** Write half, then throw (a full disk mid-write). */
  partialFail?: (p: string) => boolean;
  /** Runs before a rename (to plant a file at the target meanwhile). */
  beforeRename?: (to: string) => void;
}
function fakeVault(files: Record<string, Uint8Array> = {}) {
  const fs = new Map<string, Uint8Array>(Object.entries(files).map(([k, v]) => [k, v.slice()]));
  const dirs = new Set<string>();
  const o: FakeOpts = {};
  const log: string[] = [];
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const adapter = {
    async exists(p: string) { await tick(); return fs.has(p) || dirs.has(p); },
    async stat(p: string) { await tick(); return fs.has(p) ? { type: "file", size: fs.get(p)!.length, ctime: 0, mtime: 0 } : null; },
    async readBinary(p: string) { await tick(); log.push(`read ${p}`); if (!fs.has(p)) throw new Error("ENOENT"); return fs.get(p)!.slice().buffer; },
    async writeBinary(p: string, data: ArrayBuffer) {
      await tick(); log.push(`write ${p}`);
      if (o.failWrite?.(p)) throw new Error("EACCES");
      if (o.partialFail?.(p)) { fs.set(p, new Uint8Array(data.slice(0, Math.floor(data.byteLength / 2)))); throw new Error("ENOSPC"); }
      let u = new Uint8Array(data.slice(0));
      if (o.truncateWrite?.(p)) u = u.slice(0, Math.floor(u.length / 2));
      fs.set(p, u);
    },
    async rename(a: string, c: string) {
      await tick(); log.push(`rename ${a} ${c}`);
      o.beforeRename?.(c);
      if (o.noRename) throw new Error("rename not supported");
      if (!fs.has(a)) throw new Error("ENOENT");
      if (fs.has(c)) throw new Error("Destination file already exists!");
      fs.set(c, fs.get(a)!); fs.delete(a);
    },
    async remove(p: string) { await tick(); log.push(`remove ${p}`); fs.delete(p); },
  };
  const vault = {
    adapter,
    async createFolder(p: string) { await tick(); if (o.failCreateFolder) throw new Error("nope"); dirs.add(p); log.push(`mkdir ${p}`); },
    getAbstractFileByPath(_p: string) { return null; },
    async rename() { throw new Error("not used"); },
  };
  return { app: { vault } as any, fs, dirs, o, log };
}
const stray = (fs: Map<string, Uint8Array>) => [...fs.keys()].filter(isSecureFileStagingFile);
{
  eq(secureFileStagingPath("S/_attachments/abc.stashatt"), "S/_attachments/.abc.stashatt.tmp", "staging name is hidden, next to the file");
  assert(isSecureFileStagingFile("S/_attachments/.abc.stashatt.tmp"), "isSecureFileStagingFile");
  assert(!isSecureFileStagingFile("S/_attachments/abc.stashatt") && !isSecureFileStagingFile("S/.abc.stashsec.tmp"), "only a file's staging copy");
}
{
  const v = fakeVault();
  const s = new SecureFileStore(v.app);
  const data = te.encode("hello picture");
  const w = await s.write("Secure", KEY, info("f1", data), data);
  eq(w.path, "Secure/_attachments/f1.stashatt", "write returns the file's path");
  assert(v.log.includes("mkdir Secure/_attachments"), "the _attachments folder is made when missing");
  eq(stray(v.fs), [], "no staging file left");
  const r = await s.read(w.path, KEY);
  assert(r.ok && td.decode(r.value.data) === "hello picture" && r.value.info.name === "photo.png", "it reads back");
  const i = await s.inspect(w.path);
  assert(i.ok && i.value.fileId === "f1", "inspect without a key");
  // Never replaced.
  const before = v.fs.get(w.path)!.slice();
  const msg = await throws(() => s.write("Secure", KEY, info("f1", te.encode("other")), te.encode("other")));
  assert(!!msg && msg.includes("already there"), "a second write with the same id is refused");
  assert(v.fs.get(w.path)!.every((x, k) => x === before[k]), "and the first file is untouched");
  eq(why(await s.read("Secure/_attachments/nope.stashatt", KEY)), "missing", "a missing file reads as missing");
  // A copy under another name (sync conflict) is told apart.
  v.fs.set("Secure/_attachments/f1 (1).stashatt", v.fs.get(w.path)!);
  eq(why(await s.read("Secure/_attachments/f1 (1).stashatt", KEY)), "id-mismatch", "a conflict copy reads as id-mismatch");
  eq(why(await s.inspect("Secure/_attachments/f1 (1).stashatt")), "id-mismatch", "inspect says so too");
}
{
  // A failing write leaves nothing behind.
  const v = fakeVault();
  v.o.failWrite = (p) => p.endsWith(".tmp");
  const s = new SecureFileStore(v.app);
  const d = te.encode("x");
  assert((await throws(() => s.write("S", KEY, info("f2", d), d))) !== null, "a write that fails throws");
  eq([...v.fs.keys()], [], "and leaves no file");
}
{
  // A staging write that lands short is caught by the read-back.
  const v = fakeVault();
  v.o.truncateWrite = (p) => p.endsWith(".tmp");
  const s = new SecureFileStore(v.app);
  const d = te.encode("a longer bit of data");
  assert(((await throws(() => s.write("S", KEY, info("f3", d), d))) ?? "").includes("read-back"), "a short staging write is caught");
  eq([...v.fs.keys()], [], "and nothing is left");
}
{
  // Without rename, the file is written straight to its name.
  const v = fakeVault();
  v.o.noRename = true;
  const s = new SecureFileStore(v.app);
  const d = te.encode("no rename here");
  const w = await s.write("S", KEY, info("f4", d), d);
  assert((await s.read(w.path, KEY)).ok, "an adapter without rename still saves");
  eq(stray(v.fs), [], "and the staging copy is gone");
}
{
  // A final write that lands short (no rename) is removed.
  const v = fakeVault();
  v.o.noRename = true;
  v.o.truncateWrite = (p) => !p.endsWith(".tmp");
  const s = new SecureFileStore(v.app);
  const d = te.encode("will be cut short on the final write");
  assert(((await throws(() => s.write("S", KEY, info("f5", d), d))) ?? "").includes("intact"), "a final write that lands short throws");
  eq([...v.fs.keys()], [], "and nothing is left");
}
{
  // blind review: no rename, and the final write fails partway: the cut-short
  // file is removed, and the id can be written again.
  const v = fakeVault();
  v.o.noRename = true;
  v.o.partialFail = (p) => !p.endsWith(".tmp");
  const s = new SecureFileStore(v.app);
  const d = te.encode("a full disk cuts this one short");
  assert(((await throws(() => s.write("S", KEY, info("f7", d), d))) ?? "").includes("intact"), "a final write that throws partway is reported");
  eq([...v.fs.keys()], [], "and the cut-short file is removed");
  v.o.partialFail = undefined;
  assert((await s.write("S", KEY, info("f7", d), d)).path.endsWith("f7.stashatt"), "the same id can be written afterwards");
}
{
  // blind review: a rename refused because a file appeared at the name
  // meanwhile is NOT followed by a write over that file.
  const v = fakeVault();
  const other = te.encode("someone else's file");
  v.o.beforeRename = (to) => { if (to.endsWith("f8.stashatt")) v.fs.set(to, other); };
  const s = new SecureFileStore(v.app);
  const d = te.encode("mine");
  assert(((await throws(() => s.write("S", KEY, info("f8", d), d))) ?? "").includes("already there"), "refused as taken");
  const kept = v.fs.get("S/_attachments/f8.stashatt")!;
  assert(kept.length === other.length && kept.every((x, i) => x === other[i]), "the file that appeared is untouched");
  eq(stray(v.fs), [], "the staging copy is removed");
}
{
  // Moves: into the trash and back; refused when taken / missing.
  const v = fakeVault();
  const s = new SecureFileStore(v.app);
  const d = te.encode("move me");
  const w = await s.write("S", KEY, info("f6", d), d);
  const to = secureFileTrashPath("S", "f6", "_trash");
  await s.move(w.path, to);
  assert(!v.fs.has(w.path) && v.fs.has(to), "moved into the trash");
  assert(v.log.includes("mkdir S/_trash"), "the trash folder is made when missing");
  assert((await s.read(to, KEY)).ok, "it still opens there (bytes unchanged)");
  const taken = await (async () => { try { v.fs.set(w.path, te.encode("x")); await s.move(to, w.path); return null; } catch (e) { return (e as any).code; } })();
  eq(taken, "exists", "a move onto a taken place is refused with code exists");
  v.fs.delete(w.path);
  await s.move(to, w.path);
  assert(v.fs.has(w.path) && !v.fs.has(to), "moved back");
  const missing = await (async () => { try { await s.move(to, w.path + "x"); return null; } catch (e) { return (e as any).code; } })();
  eq(missing, "missing", "a move of a file that's gone is refused with code missing");
}
