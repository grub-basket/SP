// Run via `node scripts/tests/run.mjs`.
// Phase 1 round 2, fix review of slice (c): what an unlock / trash restore
// says and keeps when things go wrong. The words of a refusal from the
// package itself (a newer format) are kept; a file that won't go is named
// only in the console; a trash item replaced while it was being restored (the
// note deleted again on another device, at the same path) is kept.

import { fakeApp } from "./fake-app";
import { unlockBundle, restoreDeleted, LockedFileReplacedError } from "../../src/encryption-ops";
import { encryptWithKey } from "../../src/stash-crypto";
import { zipFiles } from "../../src/zip";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;

const te = new TextEncoder();
const K = crypto.getRandomValues(new Uint8Array(32));
const note = (fm: string, body = "text"): Uint8Array => te.encode(`---\n${fm}\n---\n${body}\n`);
const zip = (m: Record<string, Uint8Array>) => zipFiles(Object.entries(m).map(([name, data]) => ({ name, data })), 0);
const realWarn = console.warn;

{
  // A bundle in a newer package format: its own words (update Stashpad).
  const f = fakeApp(); f.mkdirs("G");
  f.putBytes("G/r.stashenc", await encryptWithKey(await zip({ "manifest.json": te.encode(JSON.stringify({ stashSchema: 2, rootIds: ["r"] })), "notes/r.md": note("id: r\nparent: __root__") }), K));
  let msg = "";
  try { await unlockBundle(f.app, "G/r.stashenc", K, new Set()); } catch (e) { msg = (e as Error).message; }
  assert(msg.includes("Unsupported .stash schema"), "newer format: the package's own words are kept");
  assert(f.files.has("G/r.stashenc"), "newer format: the locked file is kept");
}

{
  // The bundle won't go (a sync client holds it): the message names no file.
  const f = fakeApp(); f.mkdirs("G");
  f.putBytes("G/My Secret Title.stashenc", await encryptWithKey(await zip({ "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r"] })), "notes/r.md": note("id: r\nparent: __root__") }), K));
  const ad = f.app.vault.adapter as any; const rm = ad.remove.bind(ad);
  ad.remove = async (p: string) => { if (p.endsWith(".stashenc")) throw new Error("EBUSY: resource busy or locked, unlink '/Users/someone/Vault/G/My Secret Title.stashenc'"); return rm(p); };
  let msg = "";
  console.warn = () => { /* the console gets the raw error */ };
  try { await unlockBundle(f.app, "G/My Secret Title.stashenc", K, new Set()); } catch (e) { msg = (e as Error).message; } finally { console.warn = realWarn; }
  assert(msg.includes("EBUSY") && !msg.includes("Secret") && !msg.includes("/Users/"), "bundle in use: the code, but not the title or the path");
  assert(f.files.has("G/My Secret Title.stashenc") && ![...f.files.keys()].some((k) => k.endsWith(".md")), "bundle in use: the locked file kept, the written note removed again");
}

{
  // A trash item replaced at its path while it was being restored.
  const f = fakeApp(); f.mkdirs("F/trash");
  const mk = async (tag: string) => encryptWithKey(await zip({ "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r"] })), "notes/r.md": note("id: r\nparent: __root__", tag) }), K);
  f.putBytes("F/trash/r.stashenc", await mk("old"));
  f.putText("F/trash/r.stashmeta", JSON.stringify({ v: 1, kind: "deleted", originalFolder: "F", parentId: null, title: "", count: 1, rootId: "r", deletedAt: "x" }));
  const newer = await mk("NEW edits, deleted again elsewhere");
  let swapped = false;
  f.hooks.failCreate = (p) => { if (!swapped && p.endsWith(".md")) { swapped = true; f.putBytes("F/trash/r.stashenc", newer); } return false; };
  let err: unknown = null;
  try { await restoreDeleted(f.app, "F/trash/r.stashenc", K, new Set()); } catch (e) { err = e; }
  assert(err instanceof LockedFileReplacedError && (err as Error).message.includes("restored"), "replaced trash item: refused with the trash words");
  const kept = f.files.get("F/trash/r.stashenc");
  assert(!!kept && kept.length === newer.length && kept.every((b, i) => b === newer[i]), "replaced trash item: the new one is kept");
  assert(f.files.has("F/trash/r.stashmeta"), "replaced trash item: its sidecar is kept");
  assert(![...f.files.keys()].some((k) => k.startsWith("F/") && k.endsWith(".md")), "replaced trash item: the old copy written out was removed again");
}

{
  // The same restore with nothing replaced still works.
  const f = fakeApp(); f.mkdirs("F/trash");
  f.putBytes("F/trash/r.stashenc", await encryptWithKey(await zip({ "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r"] })), "notes/r.md": note("id: r\nparent: __root__", "body") }), K));
  f.putText("F/trash/r.stashmeta", JSON.stringify({ v: 1, kind: "deleted", originalFolder: "F", parentId: null, title: "", count: 1, rootId: "r", deletedAt: "x" }));
  const r = await restoreDeleted(f.app, "F/trash/r.stashenc", K, new Set());
  assert(r.notesWritten === 1 && !f.files.has("F/trash/r.stashenc") && !f.files.has("F/trash/r.stashmeta"), "plain restore: the note back, the trash item and sidecar gone");
}
