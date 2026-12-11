/** Tiny zip read/write wrapper over `fflate`.
 *
 *  Stashpad previously used JSZip for `.stash`, OKF `.zip`, and the encrypted
 *  rawtrash blob. JSZip pulls in legacy Promise/microtask polyfills (`lie`,
 *  `immediate`, `setimmediate`) whose IE-era code creates `<script>` elements
 *  for `onreadystatechange` scheduling. Those branches are dead in Electron
 *  (it has `setImmediate`/`MessageChannel`), but Obsidian's plugin-store
 *  scanner flags the *pattern* as "dynamic script injection / code obfuscation."
 *  `fflate` is dependency-free with no DOM polyfills, so the flagged code is
 *  gone at the root. We deliberately use fflate's SYNCHRONOUS APIs
 *  (`zipSync`/`unzipSync`): the async ones spawn a Web Worker from a
 *  `Blob(["…"], {type:"text/javascript"})` URL — another dynamic-code-execution
 *  pattern the scanner could flag — whereas the sync path runs on the main
 *  thread and lets esbuild tree-shake the worker code out entirely. Our
 *  payloads (notes + attachments) are modest, so main-thread cost is fine.
 *  (community-review-fixes)
 *
 *  Callers own path sanitization on read — `unzipFiles` returns entry names
 *  verbatim (with slashes intact) so each caller can apply the right zip-slip
 *  defense: `safeZipEntryName` (flatten) for `.stash`, `safeTrashRelPath`
 *  (preserve nested dirs) for rawtrash. */
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable, type UnzipFileInfo } from "fflate";

/** 0.140.2: decompression-bomb caps. fflate's sync `unzipSync` decompresses
 *  everything at once, but its `filter` runs off the central directory — which
 *  carries each entry's UNCOMPRESSED size — so we can reject a bomb BEFORE it
 *  inflates. Generous enough for real note+attachment bundles; blocks the
 *  ~KB-that-inflates-to-GB attack that could freeze/OOM every synced device. */
const MAX_TOTAL_INFLATED = 512 * 1024 * 1024; // 512 MiB across all entries
const MAX_ENTRY_INFLATED = 256 * 1024 * 1024; // 256 MiB single entry
const MAX_ENTRIES = 20_000;

export interface ZipEntry {
  name: string;
  data: Uint8Array | ArrayBuffer | string;
}

type ZipLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

function toU8(data: Uint8Array | ArrayBuffer | string): Uint8Array {
  if (typeof data === "string") return strToU8(data);
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data);
}

/** Build a DEFLATE-compressed zip. Names may contain `/` to nest entries. */
export function zipFiles(entries: ZipEntry[], level: ZipLevel = 6): Promise<Uint8Array> {
  const tree: Zippable = {};
  for (const e of entries) tree[e.name] = [toU8(e.data), { level }];
  return Promise.resolve(zipSync(tree, { level }));
}

/** Decode unzipped entry bytes as UTF-8 text. */
export function bytesToStr(b: Uint8Array): string {
  return strFromU8(b);
}

/** Unzip into a `{ fullEntryName: bytes }` map. Directory entries are omitted
 *  by fflate; names are returned verbatim (slashes intact) — sanitize per call site. */
export function unzipFiles(buf: Uint8Array | ArrayBuffer, caps: UnzipCaps = UNTRUSTED_CAPS): Promise<Record<string, Uint8Array>> {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Promise.resolve(unzipSync(u8, { filter: capsFilter(true, caps) }));
}

/** 0.648.0 (fix review): the decompression-bomb caps. */
export interface UnzipCaps { entry: number; total: number; entries: number }
/** For anything from outside (a `.stash` file, a cross-vault paste, an
 *  auto-imported package): the 0.140.2 caps. */
export const UNTRUSTED_CAPS: UnzipCaps = { entry: MAX_ENTRY_INFLATED, total: MAX_TOTAL_INFLATED, entries: MAX_ENTRIES };
/** For Stashpad's OWN lock and trash bundles (written here, and a locked one
 *  authenticated by its key): a lock of a note with a big attachment must
 *  open again. Still capped (memory is finite), and every builder of such a
 *  bundle refuses one over these before removing anything (unzipCapsProblem),
 *  so a bundle never exists that its own reader refuses. */
export const OWN_BUNDLE_CAPS: UnzipCaps = { entry: 1024 * 1024 * 1024, total: 2 * 1024 * 1024 * 1024, entries: 200_000 };

/** The caps as an fflate filter: throws on the first breach; `keep` =
 *  inflate the entries that pass (false: only look). */
function capsFilter(keep: boolean, caps: UnzipCaps): (f: UnzipFileInfo) => boolean {
  let total = 0, count = 0;
  return (f) => {
    count += 1;
    if (count > caps.entries) throw new Error(`Refusing to unzip: too many entries (>${caps.entries}) — possible zip bomb.`);
    // Seventh fix review of round 2: the entry's name (a file's name, with
    // its folders) to the console only; this message reaches notices.
    if (f.originalSize > caps.entry) { console.warn("[Stashpad] refusing to unzip an oversized entry", f.name); throw new Error(`Refusing to unzip: one file in it is ${Math.round(f.originalSize / 1048576)} MiB — possible zip bomb.`); }
    total += f.originalSize;
    if (total > caps.total) throw new Error(`Refusing to unzip: total size >${Math.round(caps.total / 1048576)} MiB — possible zip bomb.`);
    return keep;
  };
}

/** 0.648.0 (review round 1): why `unzipFiles(buf, caps)` would refuse this
 *  zip, or null when it would open. Reads only the central directory
 *  (inflates nothing). Every builder whose zip becomes the ONLY copy (a lock,
 *  an encrypted or plain delete to the trash, a raw-folder lock) checks this
 *  with OWN_BUNDLE_CAPS (what its reader uses) before removing the originals:
 *  a bundle over them could otherwise never be opened again. Counts and sizes
 *  only, no entry name. */
export function unzipCapsProblem(buf: Uint8Array, caps: UnzipCaps = OWN_BUNDLE_CAPS): string | null {
  let entries = 0, total = 0, biggest = 0;
  try {
    unzipSync(buf, { filter: (f) => { entries++; total += f.originalSize; biggest = Math.max(biggest, f.originalSize); return false; } });
  } catch { return "it couldn't be read back as a zip"; }
  const mib = (n: number): number => Math.round(n / 1048576);
  if (entries > caps.entries) return `it has ${entries} files (the most it can hold is ${caps.entries})`;
  if (biggest > caps.entry) return `one file in it is ${mib(biggest)} MB (the most one file can be is ${mib(caps.entry)} MB)`;
  if (total > caps.total) return `it comes to ${mib(total)} MB (the most it can hold is ${mib(caps.total)} MB)`;
  return null;
}
