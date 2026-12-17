// Run via `node scripts/tests/run.mjs`.
// Continuous review, phase 1 round 2, fourth fix review: an unlock or restore
// never puts a raw file-system error into its notice. Such an error names the
// file and its full path ("EACCES: permission denied, open '/Users/…/tax.pdf'"),
// and "Couldn't decrypt: …" showed it whole (writeRawFilesAllOrNothing, the
// first read of the encrypted file). The notice gets the code only; the error
// goes to the console.

import { fakeApp } from "./fake-app";
import { lockRawFolder, unlockRawFolder, restorePlaintextDeleted, listDeletedBlobs } from "../../src/encryption-ops";
import { errorWords, stripFsDetail, fsCodeWords } from "../../src/fs-error-words";
import { readFileSync, readdirSync } from "node:fs";
import { getSystemErrorMap } from "node:util";
import { trashKindFromSidecar } from "../../src/locked-leftover-rules";
import { zipFiles } from "../../src/zip";
(globalThis as any).window ??= { setTimeout, clearTimeout };
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;

const K = crypto.getRandomValues(new Uint8Array(32));
const fsError = (code: string, path: string): Error =>
  Object.assign(new Error(`${code}: something failed, open '/Users/you/Vault/${path}'`), { code });

async function lockedFolder() {
  const g = fakeApp();
  g.putText("Private/.stashkey", "{}");
  g.putBytes("Private/tax-return-2025.pdf", new Uint8Array([1, 2, 3]));
  const r = await lockRawFolder(g.app, "Private", K, undefined, "2026-01-01");
  assert(r.away.folder === "Private" && r.away.paths.join() === "Private/tax-return-2025.pdf", "what went is handed to the records (0.692.5), the key file isn't in it");
  return { g, blobPath: r.blobPath };
}

const quiet = console.warn;
console.warn = () => undefined;   // the raw errors go to the console on purpose
try {
  // A write that fails while the files come back.
  {
    const { g, blobPath } = await lockedFolder();
    const ad: any = g.app.vault.adapter;
    const real = ad.writeBinary.bind(ad);
    ad.writeBinary = async (p: string, d: ArrayBuffer) => { if (p.endsWith(".pdf")) throw fsError("EACCES", p); return real(p, d); };
    let msg = "";
    try { await unlockRawFolder(g.app, blobPath, K); } catch (e) { msg = (e as Error).message; }
    assert(msg !== "", "a failed write stops the unlock");
    assert(!msg.includes("/Users") && !msg.includes("tax-return"), `no path or file name in the notice: ${msg}`);
    assert(msg.includes("EACCES"), `the code is kept: ${msg}`);
    assert(await g.app.vault.adapter.exists(blobPath), "the encrypted copy is kept");
  }
  // The encrypted file itself can't be read (a sync client holds it).
  {
    const { g, blobPath } = await lockedFolder();
    const ad: any = g.app.vault.adapter;
    const real = ad.readBinary.bind(ad);
    ad.readBinary = async (p: string) => { if (p === blobPath) throw fsError("EBUSY", p); return real(p); };
    let msg = "";
    try { await unlockRawFolder(g.app, blobPath, K); } catch (e) { msg = (e as Error).message; }
    assert(msg.includes("EBUSY") && msg.includes("sync client"), `says it's in use: ${msg}`);
    assert(!msg.includes("/Users") && !msg.includes(".stashenc"), `no path in the notice: ${msg}`);
  }
  // Nothing failing: the folder comes back as before.
  {
    const { g, blobPath } = await lockedFolder();
    const r = await unlockRawFolder(g.app, blobPath, K);
    assert(r.filesWritten >= 1, "a clean unlock still writes the files");
    assert(await g.app.vault.adapter.exists("Private/tax-return-2025.pdf"), "the file is back");
  }
  // Fifth fix review: the LOCK side. The encrypted file can't be written
  // (disk full): the message has the code, not the folder's path.
  {
    const g = fakeApp();
    g.putText("Private/.stashkey", "{}");
    g.putBytes("Private/tax-return-2025.pdf", new Uint8Array([1, 2, 3]));
    const ad: any = g.app.vault.adapter;
    const real = ad.writeBinary.bind(ad);
    ad.writeBinary = async (p: string, d: ArrayBuffer) => { if (p.endsWith(".stashenc")) throw fsError("ENOSPC", p); return real(p, d); };
    let msg = "";
    try { await lockRawFolder(g.app, "Private", K, undefined, "2026-01-01"); } catch (e) { msg = (e as Error).message; }
    assert(msg.includes("ENOSPC") && msg.includes("disk is full"), `lock: says the disk is full: ${msg}`);
    assert(!msg.includes("/Users") && !msg.includes("Private"), `lock: no path in the notice: ${msg}`);
    assert(await g.app.vault.adapter.exists("Private/tax-return-2025.pdf"), "lock: the plain file is kept");
    assert(![...g.files.keys()].some((k) => k.endsWith(".stashenc")), "lock: no partial encrypted file left");
  }
  // A plain trash bundle restored, but the bundle won't go (a sync client
  // holds it): the restore is undone, the message names no file.
  {
    const te = new TextEncoder();
    const g = fakeApp(); g.mkdirs("F/trash");
    const z = await zipFiles([
      { name: "manifest.json", data: te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r"] })) },
      { name: "notes/r.md", data: te.encode("---\nid: r\nparent: __root__\n---\nMy private diary\n") },
    ], 0);
    g.putBytes("F/trash/My private diary.stashpack", z);
    g.putText("F/trash/My private diary.stashmeta", JSON.stringify({ v: 1, kind: "deleted", originalFolder: "F", parentId: null, title: "My private diary", count: 1, rootId: "r", deletedAt: "x", encrypted: false }));
    const ad: any = g.app.vault.adapter;
    const rm = ad.remove.bind(ad);
    ad.remove = async (p: string) => { if (p.endsWith(".stashpack")) throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '/Users/you/Vault/${p}'`), { code: "EBUSY" }); return rm(p); };
    let msg = "";
    try { await restorePlaintextDeleted(g.app, "F/trash/My private diary.stashpack", new Set()); } catch (e) { msg = (e as Error).message; }
    assert(msg.includes("EBUSY") && msg.includes("trash file"), `plain restore: the code and what it is: ${msg}`);
    assert(!msg.includes("/Users") && !msg.includes("diary"), `plain restore: no path or title: ${msg}`);
    assert(g.files.has("F/trash/My private diary.stashpack"), "plain restore: the bundle is kept");
    assert(![...g.files.keys()].some((k) => k.startsWith("F/") && !k.startsWith("F/trash/") && k.endsWith(".md")), "plain restore: the note written out was removed again (not there twice)");
    // Seventh fix review: the words follow the code (EPERM isn't "in use").
    ad.remove = async (p: string) => { if (p.endsWith(".stashpack")) { const e = new Error(`EPERM: operation not permitted, unlink '/V/${p}'`); throw e; } return rm(p); };
    let perm = "";
    try { await restorePlaintextDeleted(g.app, "F/trash/My private diary.stashpack", new Set()); } catch (e) { perm = (e as Error).message; }
    assert(perm.includes("EPERM: not allowed to") && !perm.includes("sync client") && !perm.includes("/V/"), `plain restore: EPERM in its own words: ${perm}`);
    // Nothing failing: restores and the bundle goes.
    ad.remove = rm;
    const r = await restorePlaintextDeleted(g.app, "F/trash/My private diary.stashpack", new Set());
    assert(r.notesWritten === 1 && !g.files.has("F/trash/My private diary.stashpack") && !g.files.has("F/trash/My private diary.stashmeta"), "plain restore: a clean one removes the bundle and its sidecar");
  }
  // Sixth fix review: a plain trash restore where one note can't be
  // written: nothing is kept (the retry used to write the root twice).
  {
    const te = new TextEncoder();
    const g = fakeApp(); g.mkdirs("F/trash");
    const z = await zipFiles([
      { name: "manifest.json", data: te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r"] })) },
      { name: "notes/r.md", data: te.encode("---\nid: r\nparent: __root__\n---\nRoot\n") },
      { name: "notes/c.md", data: te.encode("---\nid: c\nparent: r\n---\nChild\n") },
    ], 0);
    g.putBytes("F/trash/Two.stashpack", z);
    g.putText("F/trash/Two.stashmeta", JSON.stringify({ v: 1, kind: "deleted", originalFolder: "F", parentId: null, title: "Two", count: 2, rootId: "r", deletedAt: "x", encrypted: false }));
    let failChild = true;
    const tried: string[] = [];
    g.hooks.failCreate = (path) => { tried.push(path); return failChild && path.endsWith("/c.md"); };
    let msg = "";
    try { await restorePlaintextDeleted(g.app, "F/trash/Two.stashpack", new Set()); } catch (e) { msg = (e as Error).message; }
    const live = () => [...g.files.keys()].filter((k) => k.startsWith("F/") && !k.startsWith("F/trash/") && k.endsWith(".md"));
    assert(msg.includes("nothing was brought back") && msg.includes("trash item is kept"), `half restore: says nothing came back: ${msg} (writes: ${tried.join(", ")})`);
    assert(live().length === 0, `half restore: what it wrote is removed again: ${live().join(", ")}`);
    assert(g.files.has("F/trash/Two.stashpack"), "half restore: the bundle is kept");
    failChild = false;
    const r = await restorePlaintextDeleted(g.app, "F/trash/Two.stashpack", new Set());
    assert(r.notesWritten === 2 && live().length === 2, `retry: both notes once each: ${live().join(", ")}`);
  }
  // Seventh fix review: the trash item replaced while the restore runs (the
  // note restored, edited and deleted again on another device, synced in):
  // the new one is kept, what this wrote removed again.
  {
    const te = new TextEncoder();
    const g = fakeApp(); g.mkdirs("F/trash");
    const mk = async (body: string) => zipFiles([
      { name: "manifest.json", data: te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r"] })) },
      { name: "notes/r.md", data: te.encode(`---\nid: r\nparent: __root__\n---\n${body}\n`) },
    ], 0);
    const newer = await mk("Edited on the other device");
    g.putBytes("F/trash/Note.stashpack", await mk("Root"));
    g.putText("F/trash/Note.stashmeta", JSON.stringify({ v: 1, kind: "deleted", originalFolder: "F", parentId: null, title: "Note", count: 1, rootId: "r", deletedAt: "x", encrypted: false }));
    g.hooks.failCreate = (path) => { if (path.endsWith("/r.md")) g.putBytes("F/trash/Note.stashpack", newer); return false; };
    let msg = "";
    try { await restorePlaintextDeleted(g.app, "F/trash/Note.stashpack", new Set()); } catch (e) { msg = (e as Error).message; }
    const live = [...g.files.keys()].filter((k) => k.startsWith("F/") && !k.startsWith("F/trash/") && k.endsWith(".md"));
    assert(msg.includes("trash item was replaced") && !msg.includes("encrypted"), `replaced: says so: ${msg}`);
    assert(g.files.has("F/trash/Note.stashpack") && g.files.has("F/trash/Note.stashmeta"), "replaced: the new trash item and its sidecar are kept");
    assert(live.length === 0, `replaced: what it wrote is removed again: ${live.join(", ")}`);
  }
  // Seventh fix review: a write that throws in a plain restore (an attached
  // file) isn't called an encrypted copy.
  {
    const te = new TextEncoder();
    const g = fakeApp(); g.mkdirs("F/trash");
    g.putBytes("F/trash/P.stashpack", await zipFiles([
      { name: "manifest.json", data: te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r"] })) },
      { name: "notes/r.md", data: te.encode("---\nid: r\nparent: __root__\n---\nRoot ![[pic.png]]\n") },
      { name: "attachments/pic.png", data: new Uint8Array([137, 80, 78, 71]) },
    ], 0));
    const v = g.app.vault as unknown as { createBinary: (p: string, d: ArrayBuffer) => Promise<unknown> };
    const cb = v.createBinary.bind(v);
    v.createBinary = async (p: string, d: ArrayBuffer) => { if (p.endsWith("pic.png")) throw Object.assign(new Error(`ENOSPC: no space left on device, open '/V/${p}'`), { code: "ENOSPC" }); return cb(p, d); };
    let msg = "";
    try { await restorePlaintextDeleted(g.app, "F/trash/P.stashpack", new Set()); } catch (e) { msg = (e as Error).message; }
    v.createBinary = cb;
    assert(msg.includes("trash item is kept") && msg.includes("ENOSPC") && !msg.includes("encrypted") && !msg.includes("/V/"), `plain restore error: the trash item, the code, no path: ${msg}`);
    assert(g.files.has("F/trash/P.stashpack"), "plain restore error: the trash item is kept");
  }
  // Seventh fix review: listed once though two listed dirs reach it.
  {
    const g = fakeApp(); g.mkdirs("_deleted/a/from-b");
    g.putBytes("_deleted/a/from-b/z.stashenc", new Uint8Array([1, 2, 3]));
    const got = await listDeletedBlobs(g.app, ["_deleted/a", "_deleted/a/from-b"]);
    assert(JSON.stringify(got) === JSON.stringify(["_deleted/a/from-b/z.stashenc"]), `trash listing: once each: ${JSON.stringify(got)}`);
  }
} finally { console.warn = quiet; }

// Every notice: a raw error a caller passed on whole is cut to its code.
{
  const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
  eq(stripFsDetail("Couldn't restore: EBUSY: resource busy or locked, unlink '/Users/you/V/F/trash/Diary.stashpack'"), "Couldn't restore: EBUSY", "strip: unlink");
  eq(stripFsDetail("Couldn't move: EXDEV: cross-device link not permitted, rename '/a/x.md' -> '/b/x.md'. Nothing changed."), "Couldn't move: EXDEV. Nothing changed.", "strip: rename with two paths (the text after it stays)");
  eq(stripFsDetail("Couldn't lock: ENOENT: no such file or directory, open '/Users/you/V/Tax 2025.pdf' and more"), "Couldn't lock: ENOENT and more", "strip: open");
  eq(stripFsDetail("Nothing was undone: 2 notes were put under it."), "Nothing was undone: 2 notes were put under it.", "strip: the plugin's own words untouched");
  eq(fsCodeWords(new Error("File does not exist: /Vault/ESTATE PLANS/will.pdf")), "", "code words: an all-capital folder name isn't a code");
  eq(fsCodeWords(new Error("ENOSPC F/x.md")), " (ENOSPC: the disk is full)", "code words: a code without Node's colon");
  eq(fsCodeWords(Object.assign(new Error("failed"), { code: "EROFS" })), " (EROFS)", "code words: from .code");
  eq(fsCodeWords(Object.assign(new Error("failed"), { code: "ESTATE" })), "", "code words: an unknown .code isn't one");
  eq(stripFsDetail("Couldn't lock: ENOENT: no such file or directory, open '/Users/you/Vault/Bob's tax return.md'"), "Couldn't lock: ENOENT", "strip: a path with an apostrophe");
  eq(stripFsDetail("Couldn't move: EPERM: operation not permitted, rename 'C:\\V\\it's.md' -> 'C:\\V\\x.md'"), "Couldn't move: EPERM", "strip: a Windows rename with an apostrophe");
  eq(fsCodeWords(Object.assign(new Error("x"), { code: "EBUSY" })), " (EBUSY: in use by another app, such as a sync client?)", "code words: EBUSY from .code");
  eq(fsCodeWords(new Error("Couldn't find that note.")), "", "code words: none without a code");
}

// What a locked file at a trash path is, by its sidecar.
{
  const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
  eq(trashKindFromSidecar({ v: 1, kind: "deleted", deletedAt: "x" }, false), "trash", "kind deleted: trash");
  eq(trashKindFromSidecar({ v: 1, kind: "rawtrash" }, true), "trash", "kind rawtrash, unclaimed dir: trash");
  eq(trashKindFromSidecar({ v: 1, kind: "rawfolder", deletedAt: "x" }, false), "live", "a locked folder in a discovered folder's trash: live");
  eq(trashKindFromSidecar({ v: 1, parentId: null, title: "Home", count: 2, rootId: "r" }, true), "live", "a locked note's sidecar (no kind): live");
  eq(trashKindFromSidecar(null, false), "trash", "no sidecar in a discovered folder's trash: trash");
  eq(trashKindFromSidecar(null, true), "unsure", "no sidecar elsewhere: unsure");
  eq(trashKindFromSidecar("garbage", true), "unsure", "a sidecar that isn't an object: unsure");
}


// Tenth fix review: the notice strip touches only real codes (every notice
// goes through it), and catches Node's UNKNOWN; a trash item with no notes
// writes nothing at all.
{
  const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
  eq(stripFsDetail("Locked “ETA: Friday, ask 'Sam' first” (1 note)."), "Locked “ETA: Friday, ask 'Sam' first” (1 note).", "strip: a note title shaped like an error is left alone");
  eq(stripFsDetail("🍅 Pomodoro done on **EOD: wrap up, send 'report'**"), "🍅 Pomodoro done on **EOD: wrap up, send 'report'**", "strip: another all-capital title left alone");
  eq(stripFsDetail("Couldn't restore: UNKNOWN: unknown error, mkdir 'C:\\Users\\a\\OneDrive\\Folder'"), "Couldn't restore: UNKNOWN", "strip: Windows UNKNOWN loses its path");
  eq(fsCodeWords(Object.assign(new Error("x"), { code: "UNKNOWN" })), " (UNKNOWN)", "code words: UNKNOWN");
  // Confirming review of round 2: the caller's words after the error stay.
  eq(stripFsDetail("Couldn't remove “S”: EPERM: operation not permitted, rename '/v/S' -> '/v/.trash/S'. Save the key before closing."), "Couldn't remove “S”: EPERM. Save the key before closing.", "strip: the advice after the error stays");
  eq(stripFsDetail("The folder couldn't be kept (EACCES: permission denied, open '/v/a.pdf'). Nothing was changed."), "The folder couldn't be kept (EACCES). Nothing was changed.", "strip: a bracketed error keeps the sentence after it");
  eq(stripFsDetail("Couldn't lock: ENOENT: no such file or directory, open '/v/The Jones' house.md'. Try again."), "Couldn't lock: ENOENT. Try again.", "strip: an apostrophe and a space inside the path don't end it early");
  eq(stripFsDetail("Couldn't lock: EPERM: operation not permitted, open '/v/cut off"), "Couldn't lock: EPERM", "strip: no closing quote: to the end of the line");
  // Confirming review 2: a closing curly quote / bracket after the path, and
  // a title shaped like an error earlier on the same line.
  eq(stripFsDetail("Couldn't remove “EPERM: operation not permitted, rename '/v/S' -> '/v/.trash/S'”"), "Couldn't remove “EPERM”", "strip: a curly quote after the path doesn't show the destination");
  eq(stripFsDetail("Couldn't move [EACCES: permission denied, rename '/v/a' -> '/v/b'] — nothing changed"), "Couldn't move [EACCES] — nothing changed", "strip: a bracket after the path");
  eq(stripFsDetail("“ETA: Friday, ask 'Sam' first”: EPERM: operation not permitted, open '/v/Tax.pdf'"), "“ETA: Friday, ask 'Sam' first”: EPERM", "strip: a title shaped like an error doesn't shield a real error after it");
  // Confirming review 3: any character after the path's closing quote but a
  // letter or digit ends it (a backtick, hyphen or star fell back to an
  // earlier quote and showed the destination).
  eq(stripFsDetail("Couldn't move `EPERM: operation not permitted, rename '/v/a.md' -> '/w/Secret/b.md'`"), "Couldn't move `EPERM`", "strip: a backtick after the path");
  eq(stripFsDetail("EPERM: operation not permitted, rename '/v/a.md' -> '/w/b.md'-retry"), "EPERM-retry", "strip: a hyphen after the path");
  eq(stripFsDetail("Couldn't lock: EPERM: operation not permitted, open '/v/a.md'. Don't close it."), "Couldn't lock: EPERM. Don't close it.", "strip: an apostrophe inside a word after the error isn't an end");
  // Confirming review 4: Node's nameless codes, and a non-string.
  eq(stripFsDetail("Couldn't restore: Unknown system error -70: Unknown system error -70, open '/Volumes/Share/Taxes/Tax.pdf'"), "Couldn't restore: Unknown system error -70", "strip: an unnamed system error loses its path");
  eq(stripFsDetail(undefined as unknown as string), "", "strip: undefined doesn't throw");
  // Confirming review 7: every code in Node's own map strips (the list had
  // gaps: E2BIG, ENONET, EUNATCH, EOF, the EAI_* ones).
  {
    // EOF is left out on purpose (a stream code; a word in titles).
    const missed = [...getSystemErrorMap().values()].map((v) => v[0]).filter((c) => c !== "EOF")
      .filter((c) => stripFsDetail(`Couldn't open: ${c}: some words, open '/Users/you/Tax.pdf'`) !== `Couldn't open: ${c}`);
    eq(missed, [], "strip: every code in Node's error map is stripped");
  }
  // Confirming review 9: "EOF" isn't a file error code, and titles keep it.
  eq(stripFsDetail("Moved “EOF: tidy notes, ping 'Sam'” to Archive"), "Moved “EOF: tidy notes, ping 'Sam'” to Archive", "strip: an EOF title is left alone");
  // and codes it didn't know
  eq(stripFsDetail("Couldn't delete: ENXIO: no such device or address, unlink '/Volumes/N/Taxes/trash/Tax return.stashenc'"), "Couldn't delete: ENXIO", "strip: ENXIO loses its path");
  eq(fsCodeWords(Object.assign(new Error("EILSEQ: illegal byte sequence, open '/v/EIO/tax.pdf'"), { code: "EILSEQ" })), " (EILSEQ)", "code words: Node's own code, not a folder named like one");
  eq(fsCodeWords(Object.assign(new Error("EZZZ: odd, open '/v/EIO/tax.pdf'"), { code: "EZZZ" })), "", "code words: an unlisted .code: the message isn't read for one");
}
{
  const te = new TextEncoder();
  const g = fakeApp(); g.mkdirs("F/trash");
  const z = await zipFiles([
    { name: "manifest.json", data: te.encode(JSON.stringify({ stashSchema: 1, rootIds: [] })) },
    { name: "attachments/pic.png", data: new Uint8Array([1, 2, 3]) },
  ], 0);
  g.putBytes("F/trash/Empty.stashpack", z);
  g.putText("F/trash/Empty.stashmeta", JSON.stringify({ v: 1, kind: "deleted", originalFolder: "F", parentId: null, title: "Empty", count: 0, rootId: "r", deletedAt: "x", encrypted: false }));
  const before = new Set(g.files.keys());
  const v = g.app.vault as unknown as { createBinary: (p: string, d: ArrayBuffer) => Promise<unknown> };
  const cb = v.createBinary.bind(v); let writes = 0;
  v.createBinary = async (p: string, d: ArrayBuffer) => { writes++; return cb(p, d); };
  let msg = "";
  try { await restorePlaintextDeleted(g.app, "F/trash/Empty.stashpack", new Set()); } catch (e) { msg = (e as Error).message; }
  v.createBinary = cb;
  assert(writes === 0, `empty trash item: its attachment is never written (a leftover one could stay): ${writes}`);
  assert(msg.includes("no notes in it") && msg.includes("kept as it was"), `empty trash item: its own message: ${msg}`);
  assert([...g.files.keys()].every((k) => before.has(k)), "empty trash item: nothing written (not even its attachment)");
  assert(g.files.has("F/trash/Empty.stashpack") && g.files.has("F/trash/Empty.stashmeta"), "empty trash item: kept with its sidecar");
}

// Confirming review of round 2: a notice built straight from an error's
// message (`new Notice(… e.message …)`) skipped the strip that notify() does,
// and showed a file's full path. Every such notice goes through notify().
{
  const bad: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${ent.name}`;
      if (ent.isDirectory()) { walk(p); continue; }
      if (!p.endsWith(".ts")) continue;
      readFileSync(p, "utf8").split("\n").forEach((line, i) => {
        // Confirming review 2: and an error's text passed on in a result
        // (`${r.error}`), or any `.message`, on the same line.
        if (/new Notice\(/.test(line) && /\b(e|err|error|ex)\b\)?\??\.message|as Error\)\??\.message|String\((e|err)\)|\$\{[a-z]+\.error\}/.test(line)) bad.push(`${p}:${i + 1}`);
      });
    }
  };
  walk("src");
  { // 0.672.1: an error about one note: never a covered note's name or words
    const fs = Object.assign(new Error("EACCES: permission denied, open '/v/My secret.md'"), { code: "EACCES" });
    const yaml = new Error("Nested mappings are not allowed at line 2: title: My secret");
    const got = [errorWords(fs, false), errorWords(fs, true), errorWords(yaml, true), errorWords(new Error("no key"), false), errorWords(undefined, false)];
    assert(JSON.stringify(got) === JSON.stringify([" (EACCES: not allowed to)", " (EACCES: not allowed to)", "", " (no key)", ""]), `errorWords: ${JSON.stringify(got)}`);
  }
  assert(bad.length === 0, `notices built from an error's message go through notify(): ${bad.join(", ")}`);
}
