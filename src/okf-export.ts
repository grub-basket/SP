import { TFile } from "obsidian";
import type { App } from "obsidian";
import { attachmentRefParts } from "./attachment-refs";
import { splitFrontmatter, attachmentForRef, unbundledEmbed, bodyStart, isAttachedFile, bundleNamer, notBundled } from "./stash-package";
import { frontmatterParts } from "./frontmatter-patch";
import { mdLinkPath } from "./moved-links";
import { okfTitleFromFile, buildOkfIndex, OKF_LEGEND } from "./okf";

/** OKF export (Phase 4): turn an exported subtree into an OKF BUNDLE — concept
 *  markdown files whose frontmatter carries the bare OKF spec keys
 *  (`type`/`title`/`description`/`tags`/`timestamp`) mapped from our `okf*` fields,
 *  while KEEPING `id`/`okf*` redundantly so the bundle re-imports into Stashpad
 *  losslessly — plus a scope-adjusted `index.md`, a `_okf.md` legend, and the
 *  referenced attachments. Packaged as .zip and/or .tar.gz (fflate for zip,
 *  a tiny tar writer + the platform `CompressionStream` for .tar.gz). The
 *  Stashpad-native `.stash` remains a separate option. */

export interface BundleFile { name: string; data: Uint8Array; }

const te = new TextEncoder();
const enc = (s: string): Uint8Array => te.encode(s);

/** Minimal YAML scalar: quote when it has YAML-significant chars (the okf link
 *  values contain []() etc.). */
function yamlScalar(v: unknown): string {
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  const s = String(v ?? "");
  // 0.653.16 (review (n) r2 M2): also quote what YAML reads as something else
  // at the start (a quote, a list dash, a complex-key `?`) and the words and
  // numbers it would not read back as a string — unquoted, `'Quoted' idea`
  // broke the whole block, so `id` was lost on re-import.
  // 0.653.29 (review (n) r7 M3): and any line break — unquoted, a two-line
  // description made the block invalid YAML (JSON.stringify writes it as \n).
  if (/[:#[\]{}",&*!|>%@`\r\n]|^\s|\s$|^$|^['\-?]/.test(s)) return JSON.stringify(s);
  if (/^(?:true|false|yes|no|on|off|null|~|[-+]?(?:\d[\d_]*)?\.?\d+(?:e[-+]?\d+)?|0x[\da-f]+|0o[0-7]+|\.inf|\.nan)$/i.test(s)) return JSON.stringify(s);
  return s;
}

/** Inject the OKF spec keys at the TOP of a note's frontmatter, mapped from its
 *  `okf*` fields, keeping the rest of the frontmatter verbatim (so id/parent/okf*
 *  survive for a lossless Stashpad re-import). */
export function toConceptMarkdown(raw: string, file: Pick<TFile, "basename">): string {
  // 0.666.0 (TODO L106, L149, L334): found as Obsidian finds it, past a byte-order
  // mark (left out of the copy); a block that wasn't recognised got a second one above it, so the
  // copy's id was lost on re-import.
  const text = raw.replace(/^\uFEFF/, "");
  const { fm } = splitFrontmatter(text);
  // Phase 2 review (n) round 1: a key the note already has at the top level
  // is NOT added again. A second `title:` / `tags:` made the whole block
  // invalid YAML, so the exported copy lost every key, `id` included, and
  // could not be re-imported. The note's own value stands.
  const fmBlock = frontmatterParts(text)?.yamlText;
  const has = (key: string): boolean => fmBlock !== undefined && new RegExp(`^(["']?)${key}\\1[ \\t]*:`, "m").test(fmBlock);
  const lines: string[] = [];
  if (!has("type")) lines.push(`type: ${yamlScalar(typeof fm.okfType === "string" && fm.okfType ? fm.okfType : "concept")}`);
  if (!has("title")) lines.push(`title: ${yamlScalar(typeof fm.okfTitle === "string" && fm.okfTitle ? fm.okfTitle : okfTitleFromFile(file as Parameters<typeof okfTitleFromFile>[0]))}`);
  if (!has("description") && typeof fm.okfDescription === "string" && fm.okfDescription) lines.push(`description: ${yamlScalar(fm.okfDescription)}`);
  const tags = fm.okfTags;
  if (!has("tags") && Array.isArray(tags) && tags.length) { lines.push("tags:"); for (const t of tags) lines.push(`  - ${yamlScalar(t)}`); }
  const ts = (typeof fm.okfTimestamp === "string" && fm.okfTimestamp) || (typeof fm.modified === "string" && fm.modified) || (typeof fm.created === "string" && fm.created) || "";
  if (!has("timestamp") && ts) lines.push(`timestamp: ${yamlScalar(ts)}`);
  if (!lines.length) return text;
  const block = lines.join("\n");
  const open = fmBlock === undefined ? null : /^---[ \t]*\r?\n/.exec(text);
  if (open) return open[0] + block + "\n" + text.slice(open[0].length);
  return `---\n${block}\n---\n${text}`; // note had no frontmatter
}

/** Build the OKF bundle's files for an exported subtree (within `folder`). */
export async function buildOkfBundleFiles(
  app: App, files: TFile[], folder: string, scopeIds: Set<string>,
  /** Gets the linked files that aren't in it, in words (0.671.0). */
  leftOut?: string[],
): Promise<BundleFile[]> {
  const out: BundleFile[] = [];
  const warnings = new Set<string>();
  const attachments = new Map<string, TFile>(); // BUNDLE name -> file (dedup)
  // 0.211.8: identity is the vault PATH, not the basename — same fix as the .stash
  // exporter (F2). Two attachments named diagram.png in different folders otherwise
  // collapse into one bundle entry and both notes point at whichever won.
  const nameFor = bundleNamer();
  // 0.666.0 (TODO L150): a note called index.md or _okf.md had the bundle's own
  // file of that name written over it.
  const notAttached: [path: string, ref: string, note: string][] = [];
  const noteNames = bundleNamer();
  for (const own of ["index.md", "_okf.md"]) noteNames({ path: `\0${own}`, name: own } as Parameters<typeof noteNames>[0]);
  const noteName = (f: TFile): string => noteNames(f);
  // `[^[\]]` rather than `[^\]]` — bounds each attempt at the next bracket so a run of
  // unterminated `![[` can't be rescanned quadratically (the F1 fix, applied here too).
  const EMBED_RE = /(!?)\[\[([^[\]]+?)\]\]/g; // 0.653.49: plain links to attached files too
  for (const f of files) {
    const raw = await app.vault.read(f);
    // 0.211.8: rewrite embeds to RELATIVE MARKDOWN links pointing into `_attachments/`.
    // The bundle carried the attachment bytes but left `![[some/vault/path.png]]`
    // untouched, so nothing outside the source vault could resolve them — the
    // attachments were exported but unusable, and OKF consumers expect relative
    // markdown links, not Obsidian wikilinks. Resolution is synchronous
    // (getFirstLinkpathDest), so this fits in a plain replace.
    const from = bodyStart(raw);
    const rewritten = raw.replace(EMBED_RE, (m: string, bang: string, innerRaw: string, at: number) => {
      if (!bang && at < from) return m; // a property
      const parts = String(innerRaw).split("|");
      const alias = parts.length > 1 ? parts.slice(1).join("|").trim() : "";
      const { path: written, rest } = attachmentRefParts(parts[0]);
      const inner = written.trim();
      // An embed asks the same rule as every other bundle (T3172): `![[Note]]`
      // shows a note, it doesn't attach one, so the note isn't copied out of the
      // vault with it. It stays as written; so does a canvas or a base, named as
      // left out.
      const ref = inner + rest;
      if (bang && !inner) return m; // `![[#heading]]`: this note itself
      // 0.209.0: same defensive fallback as the .stash exporter — see the longer
      // note there. Measured, getFirstLinkpathDest already handles full paths;
      // this only covers a not-yet-indexed file.
      // Narrow: getAbstractFileByPath can return a folder.
      const byPath = app.vault.getAbstractFileByPath(inner);
      const af = bang ? attachmentForRef(app, ref, f.path)
        : app.metadataCache.getFirstLinkpathDest(inner, f.path) ?? (byPath instanceof TFile ? byPath : null);
      if (!bang && !(af && af.extension !== "md" && (isAttachedFile(af) || nameFor.has(af.path)))) {
        if (af && af.extension !== "md") notAttached.push([af.path, inner, f.path]);
        return m;
      }
      if (!af) {
        const why = unbundledEmbed(app, ref, f.path, true);
        if (why) warnings.add(why);
        return m;
      }
      const bn = nameFor(af);
      attachments.set(bn, af);
      return `${bang}[${alias || af.name}](_attachments/${mdLinkPath(bn)})`;
    });
    out.push({ name: noteName(f), data: enc(toConceptMarkdown(rewritten, f)) });
  }
  // An embed further on can still have brought the file in.
  for (const [path, ref, note] of notAttached) if (!nameFor.has(path)) warnings.add(notBundled(ref, note));
  for (const [name, af] of attachments) {
    out.push({ name: `_attachments/${name}`, data: new Uint8Array(await app.vault.readBinary(af)) });
  }
  out.push({ name: "index.md", data: enc(await buildOkfIndex(app, folder, scopeIds, noteName)) });
  out.push({ name: "_okf.md", data: enc(`# About this bundle\n\n${OKF_LEGEND.replace(/^> /gm, "")}\n`) });
  if (warnings.size) { out.push({ name: "warnings.txt", data: enc([...warnings].join("\n")) }); leftOut?.push(...warnings); }
  return out;
}

/** Zip the bundle (fflate, dependency-free). */
export async function zipBundle(files: BundleFile[]): Promise<Uint8Array> {
  const { zipFiles } = await import("./zip");
  return zipFiles(files.map((f) => ({ name: f.name, data: f.data })));
}

// ---- minimal tar (ustar) + gzip, no dependency ----
function octal(n: number, len: number): string {
  return n.toString(8).padStart(len - 1, "0") + "\0";
}
/** 0.211.8: truncate to at most `max` UTF-8 BYTES without splitting a codepoint.
 *  `name.slice(0, 100)` counted JS characters, so any non-ASCII name (an accent, CJK,
 *  an emoji) encoded to more than 100 bytes and `put`'s `subarray(0, len)` then cut it
 *  mid-sequence — writing a tar header with an invalid filename that extractors show
 *  as mojibake or reject. Back off over continuation bytes (10xxxxxx) so the kept
 *  prefix is always whole. */
function truncUtf8(s: string, max: number): string {
  const b = enc(s);
  if (b.length <= max) return s;
  let end = max;
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(b.subarray(0, end));
}
function tarHeader(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (s: string, off: number, len: number) => { const b = enc(s); h.set(b.subarray(0, len), off); };
  put(truncUtf8(name, 100), 0, 100); // a longer one is in the pax record before it
  put(octal(0o644, 8), 100, 8);   // mode
  put(octal(0, 8), 108, 8);       // uid
  put(octal(0, 8), 116, 8);       // gid
  put(octal(size, 12), 124, 12);  // size
  put(octal(0, 12), 136, 12);     // mtime (0 — deterministic; Date.* is unavailable here anyway)
  put("        ", 148, 8);        // checksum placeholder (spaces)
  put(type, 156, 1);              // '0' = normal file, 'x' = pax record
  put("ustar\0", 257, 6); put("00", 263, 2);
  let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
  put(octal(sum, 8), 148, 8);
  return h;
}
/** 0.666.0 (TODO L122, L182): a name over the header's 100 bytes, as a pax record
 *  in front of its file ("<length> path=<name>"). It was cut, `.md` and id included. */
function paxPath(name: string): BundleFile {
  const rest = enc(` path=${name}\n`).length;
  let len = rest + 1;
  while (String(len).length + rest !== len) len = String(len).length + rest;
  return { name: "PaxHeader", data: enc(`${len} path=${name}\n`) };
}
export function buildTar(files: BundleFile[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  const all = files.flatMap((f) => enc(f.name).length > 100 ? [{ ...paxPath(f.name), type: "x" }, { ...f, type: "0" }] : [{ ...f, type: "0" }]);
  for (const f of all) {
    const header = tarHeader(f.name, f.data.length, f.type);
    parts.push(header, f.data);
    total += 512 + f.data.length;
    const pad = (512 - (f.data.length % 512)) % 512;
    if (pad) { parts.push(new Uint8Array(pad)); total += pad; }
  }
  parts.push(new Uint8Array(1024)); total += 1024; // two zero blocks = EOF
  const tar = new Uint8Array(total);
  let off = 0; for (const p of parts) { tar.set(p, off); off += p.length; }
  return tar;
}
async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("gzip");
  const stream = new Response(data as unknown as ArrayBuffer).body!.pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** Tar + gzip the bundle (no dependency). */
export async function tarGzBundle(files: BundleFile[]): Promise<Uint8Array> {
  return gzip(buildTar(files));
}
