/* 0.689.0 (RL-12): encrypts plain files lying in an open secure folder, and moves
 * such notes out again as the files they were. What becomes what, and the words, are
 * in secure-import.ts.
 *
 * The rule of both directions: the copy made is read back and compared before
 * anything is removed, and what is removed is first read again: if it isn't what was
 * copied, it stays. */
import { TFile, TFolder, type App } from "obsidian";
import { packedHistoryOwner, packedHistoryPath } from "./edit-history";
import { KEY_COPY_NAME, isKeystoreFile } from "./folder-keystore";
import { readId, newId } from "./id-service";
import { secureHeaderFor, secureTypeForName } from "./secure-convert";
import { cleanSecureFileName, SECURE_FILE_MAX_BYTES, type SecureFileRef } from "./secure-file-format";
import { IMPORTED_KEY, groupsOf, heldBack, importedFileOf, linkTargets, nameOf, pointLinks, noteFromText, planImport, textFromNote, type ImportOutcome, type ImportedFile, type PlainIn, type PlannedNote } from "./secure-import";
import { isHomeText } from "./secure-home-mark";
import { SECURE_MAX_BODY_BYTES, SECURE_TRASH_DIR, secureNoteFileName } from "./secure-note-format";
import type { SecureSession } from "./secure-session";
import { holdsNoPlain } from "./secure-write-guard";
import { serializeNote, splitForImport } from "./stash-package";
import { linkedFromOutside, trashVaultFile } from "./trash";
import { ROOT_ID } from "./types";

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const sumOf = async (b: Uint8Array): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b as unknown as BufferSource)), (x) => x.toString(16).padStart(2, "0")).join("");
const kindOf = (e: unknown): string => (e as Error)?.name ?? "error"; // never a message: it can hold a file's name
/** Null for a file that isn't UTF-8 text: kept byte for byte, as a file. */
function textOf(b: Uint8Array): string | null {
  if (b.length > SECURE_MAX_BODY_BYTES) return null;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b); } catch { return null; }
}

export interface ImportChecks {
  /** not now, with everything that belongs to it (it's being edited) */
  waits?: (f: TFile) => boolean;
  /** asked right before a readable copy is removed: is it still fine to? */
  mayRemove?: (f: TFile) => Promise<boolean>;
}
/** `refused`: the files that trying again won't help with until something changes. */
export type ImportRun = ImportOutcome & { refused: TFile[]; waiting: number };

/** Encrypt `files` (plain files in the secure folder `at`, whose open session is
 *  `session`) and remove them. */
export async function encryptPlainFiles(app: App, at: string, session: SecureSession, files: readonly TFile[], o: ImportChecks = {}): Promise<ImportRun> {
  const mayRemove = o.mayRemove ?? (async () => true), refused: TFile[] = [];
  const out: ImportOutcome = { made: [], encrypted: 0, tooBig: 0, changed: 0, failed: 0, outside: 0, own: 0, used: 0, stopped: false };
  const rel = (f: TFile): string => f.path.slice(at.length + 1);
  const read = async (f: TFile): Promise<Uint8Array> => new Uint8Array(await app.vault.readBinary(f));
  // A picture or document that notes elsewhere show has to stay for them.
  const usedOutside = (of: readonly TFile[]): Set<string> => linkedFromOutside(app.metadataCache.resolvedLinks ?? {}, of.filter((f) => f.extension !== "md").map((f) => f.path),
    { has: (src: string) => src.startsWith(`${at}/`) });
  const used = usedOutside(files);
  const byRel = new Map<string, TFile>(), outside = new Map<string, TFile[]>(), input: PlainIn[] = [];
  /** Notes that couldn't be read: what's known of them keeps what belongs to them here. */
  const broken = new Set<string>();
  const linksOf = (f: TFile, text: string) => linkTargets(text).map((l) => ({ ...l, file: app.metadataCache.getFirstLinkpathDest(l.target, f.path) }))
    .filter((l): l is { target: string; embed: boolean; file: TFile } => l.file instanceof TFile && l.file.extension !== "md");
  for (const f of files) {
    // A key file, or a copy of one a sync service made: what it locks opens only with it.
    if (isKeystoreFile(f.path) || f.name.startsWith(KEY_COPY_NAME.replace(/\.[^.]+$/, ""))) { out.own++; refused.push(f); continue; }
    if (used.has(f.path)) { out.used++; refused.push(f); continue; }
    if (f.stat.size > SECURE_FILE_MAX_BYTES) { out.tooBig++; refused.push(f); continue; }
    byRel.set(rel(f), f);
    if (f.extension !== "md") { input.push({ rel: rel(f) }); continue; }
    try {
      const text = textOf(await read(f));
      if (text === null) { input.push({ rel: rel(f) }); continue; }
      // The secure folder's Home (or a copy of it): it says the folder is one.
      if (f.parent?.path === at && isHomeText(text)) { out.own++; refused.push(f); byRel.delete(rel(f)); continue; }
      const { fm } = splitForImport(text);
      // Any link to a file in here; of files elsewhere only what the note shows.
      const linked = [...new Set([...linksOf(f, text).filter((l) => l.embed || l.file.path.startsWith(`${at}/`)).map((l) => l.file),
        // ... and whatever Obsidian itself counts as one.
        ...Object.keys(app.metadataCache.resolvedLinks?.[f.path] ?? {}).filter((l) => l.startsWith(`${at}/`)).map((l) => app.vault.getAbstractFileByPath(l)).filter((l): l is TFile => l instanceof TFile && l.extension !== "md")])];
      outside.set(rel(f), linked.filter((a) => a.extension !== "md" && a.stat.size <= SECURE_FILE_MAX_BYTES));
      input.push({ rel: rel(f), note: { id: readId(fm.id), parent: readId(fm.parent) }, attached: linked.filter((a) => a.path.startsWith(`${at}/`) && !used.has(a.path)).map(rel) });
    } catch {
      broken.add(rel(f));
      const fm = app.metadataCache.getFileCache(f)?.frontmatter;
      const links = Object.keys(app.metadataCache.resolvedLinks?.[f.path] ?? {});
      input.push({ rel: rel(f), note: { id: readId(fm?.id), parent: readId(fm?.parent) }, attached: links.filter((l) => l.startsWith(`${at}/`)).map((l) => l.slice(at.length + 1)) });
    }
  }
  // Attached files that aren't part of this: the note gets an encrypted copy.
  for (const [r, linked] of outside) outside.set(r, linked.filter((a) => !a.path.startsWith(`${at}/`) || !byRel.has(rel(a))));
  // The ids notes had in their own files, for notes under them that come later.
  const wasId = new Map<string, string>();
  for (const h of session.headerList()) {
    const block = importedFileOf(h)?.frontmatter, old = block && /^id:/m.test(block) ? readId(splitForImport(block).fm.id) : null;
    if (old) wasId.set(old, h.id);
  }

  // The history Edit History has put next to each file goes in the same note.
  const history = new Set<string>();
  for (const [r, f] of [...byRel]) {
    const h = app.vault.getAbstractFileByPath(packedHistoryPath(f.path));
    if (!(h instanceof TFile)) continue;
    if (h.stat.size > SECURE_FILE_MAX_BYTES) { out.tooBig++; refused.push(h); continue; }
    history.add(rel(h)); byRel.set(rel(h), h);
    for (const i of input) if (i.rel === r || i.attached?.includes(r)) i.attached = [...(i.attached ?? []), rel(h)];
    if (!input.some((i) => i.rel === rel(h))) input.push({ rel: rel(h) });
  }
  const count = (rels: readonly string[]): number => rels.filter((r) => !history.has(r)).length;

  const ids = new Map<string, string>();
  /** What each plain file held when it was sealed, and whether every note it belongs to has it. */
  const sealed = new Map<string, string>(), missed = new Set<string>(), elsewhere = new Set<string>();
  const trashed = (id: string): Promise<boolean> => app.vault.adapter.exists(`${at}/${SECURE_TRASH_DIR}/${secureNoteFileName(id)}`);

  const one = async (p: PlannedNote): Promise<void> => {
    const f = byRel.get(p.key);
    if (broken.has(p.key)) throw new Error("couldn't be read");
    // Without the note it's under it would lose its place: both wait.
    if (p.parent && !p.parent.endsWith("/") && !ids.has(p.parent)) throw new Error("the note above it isn't done");
    const own = f ? await read(f) : new TextEncoder().encode(p.key);
    let fm: Record<string, unknown> = {}, body = `${nameOf(p.key)}\n`, kept: ImportedFile = { path: p.key }, parent = p.parent ? ids.get(p.parent) : undefined;
    if (p.kind === "note") {
      const text = textOf(own);
      if (text === null) throw new Error("not text any more");
      const split = splitForImport(text);
      fm = { ...split.fm };
      ({ body, kept } = noteFromText(p.key, text, fm, split.body));
      // Under the note it was under, when that one is here already.
      const up = !p.parent || p.parent.endsWith("/") ? readId(fm.parent) : null;
      if (up && up !== ROOT_ID) parent = [up, wasId.get(up)].find((x) => x && session.header(x)) ?? parent;
    }
    const data: { name: string; bytes: Uint8Array; from: string; rel?: string }[] = [];
    for (const r of p.files) data.push({ name: nameOf(r), bytes: r === p.key ? own : await read(byRel.get(r)!), from: `${at}/${r}`, rel: r });
    for (const a of outside.get(p.key) ?? []) { data.push({ name: a.name, bytes: await read(a), from: a.path }); if (!a.path.startsWith(`${at}/`)) elsewhere.add(a.path); }

    // Two attached files with one name: told apart, and the note's links with them.
    const taken = new Set<string>(), nameFor = new Map<string, string>();
    const historyLast = [...data].sort((x, y) => Number(!!x.rel && history.has(x.rel)) - Number(!!y.rel && history.has(y.rel)));
    if (p.kind === "note") for (const d of historyLast) {
      // (A history is found by the name of its file, so it follows that one's.)
      const of = d.rel && history.has(d.rel) ? nameFor.get(packedHistoryOwner(d.from) ?? "") : undefined;
      d.name = cleanSecureFileName(of === undefined ? d.name : packedHistoryPath(of));
      const dot = d.name.lastIndexOf("."), [stem, ext] = dot > 0 ? [d.name.slice(0, dot), d.name.slice(dot)] : [d.name, ""];
      let name = d.name;
      for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${stem} ${i}${ext}`;
      taken.add(name.toLowerCase()); d.name = name; nameFor.set(d.from, name);
    }
    if (f && p.kind === "note") {
      const shown: Record<string, string> = {};
      for (const l of linksOf(f, textOf(own) ?? "")) { const n = nameFor.get(l.file.path); if (n && n !== l.target) shown[l.target] = n; }
      if (Object.keys(shown).length) kept.shown = shown;
    }

    // Never the id in its own frontmatter: two devices can hold two versions of it.
    // Its attached files count too: a device that doesn't have them all yet must
    // not make the same note without them (one of the two would replace the other).
    // (Not their history, which is never quite the same on two devices.)
    const main = data.filter((d) => !d.rel || !history.has(d.rel));
    const all = new TextEncoder().encode([await sumOf(own), ...await Promise.all(main.map(async (d) => `${d.name}\n${await sumOf(d.bytes)}`))].join("\n"));
    const c = await session.importId(p.key, all), h = session.header(c);
    let id: string | null = null, there = false;
    if (h) {
      // Made before, here or on another device, and the plain file came (back) after it.
      const b = JSON.stringify(importedFileOf(h)) === JSON.stringify(kept) ? await session.bodyOnDisk(c) : null;
      if (b === body && await holds(session, h.files ?? [], main)) { id = c; there = true; }
    } else if (!(await trashed(c)) && !(await app.vault.adapter.exists(`${at}/${secureNoteFileName(c)}`))) id = c;
    if (!id) do id = newId(8); while (session.header(id) || await trashed(id));

    // A note that's there already still gets the history it doesn't have.
    const missing: typeof data = [];
    for (const d of data) if (!there || (!main.includes(d) && !(await holds(session, h?.files ?? [], [d])))) missing.push(d);
    if (!there || missing.length) {
      const refs: SecureFileRef[] = [];
      try {
        for (const d of missing) {
          const ref = await session.addFile({ name: d.name, type: secureTypeForName(d.name), data: d.bytes });
          refs.push(ref);
          const back = await session.readFile(ref.id);
          if (!back.ok || !sameBytes(back.value.data, d.bytes)) throw new Error("the encrypted copy isn't the same");
        }
        const time = (n?: number): string => new Date(n || Date.now()).toISOString();
        const header = there && h ? { ...h, files: [...h.files ?? [], ...refs] } : secureHeaderFor({
          fm: { ...fm, created: fm.created ?? time(f?.stat.ctime), ...(f ? { modified: fm.modified ?? time(f.stat.mtime) } : {}), imported: true, [IMPORTED_KEY]: kept },
          body, id, parent: parent && session.header(parent) ? parent : ROOT_ID, files: refs, now: new Date().toISOString(),
        });
        // (The store opens what it sealed, and reads back what it wrote.)
        await session.saveNote({ header, body });
      } catch (e) {
        await session.discardFiles(refs.map((r) => r.id)).catch(() => 0);
        throw e;
      }
    }
    ids.set(p.key, id);
    for (const d of data) if (d.rel) sealed.set(d.rel, sealed.has(d.rel) && sealed.get(d.rel) !== await sumOf(d.bytes) ? "" : await sumOf(d.bytes));
    if (p.kind === "note") sealed.set(p.key, await sumOf(own));
  };

  const all = planImport(input), held = heldBack(all, (r) => !!o.waits?.(byRel.get(r)!));
  const plan = held.size ? planImport(input.filter((f) => !held.has(f.rel))) : all;
  for (const p of plan) {
    if (!session.isOpen || session.isLocking) { out.stopped = true; break; }
    try { await one(p); }
    catch (e) {
      if (!session.isOpen || session.isLocking) { out.stopped = true; break; }
      if (p.kind !== "folder") { missed.add(p.key); console.warn("[Stashpad] a file in a secure folder couldn't be encrypted", kindOf(e)); }
    }
  }
  out.outside = elsewhere.size;

  // Only now the plain ones, a note together with its attached files: if one of
  // them has to stay, so do the others, or the note left behind would lose them.
  const groups = new Map<string, string[]>();
  for (const [r, g] of groupsOf(plan)) { const l = groups.get(g); if (l) l.push(r); else groups.set(g, [r]); }
  const isThere = (r: string): boolean => !!app.vault.getAbstractFileByPath(byRel.get(r)!.path);
  const asSealed = async (r: string): Promise<boolean> => {
    const f = byRel.get(r)!;
    // Moved or renamed meanwhile (maybe out of here, on purpose), being edited, or changed.
    return f.path === `${at}/${r}` && await mayRemove(f) && await sumOf(await read(f)) === sealed.get(r);
  };
  const gone: string[] = [];
  const keys = new Set(plan.filter((p) => p.kind !== "folder").map((p) => p.key));
  for (const members of groups.values()) {
    // Notes first: if one can't go, the files it shows haven't gone either.
    const there = members.filter(isThere).sort((a, b) => Number(!/\.md$/i.test(a)) - Number(!/\.md$/i.test(b))); // (removed meanwhile: the encrypted one stays)
    if (members.some((r) => !sealed.has(r))) {
      // Not all in encrypted notes: one failed, or the folder was locked before it.
      if (members.some((r) => missed.has(r))) { out.failed += count(there); refused.push(...there.map((r) => byRel.get(r)!)); }
      continue;
    }
    try {
      if (usedOutside(there.map((r) => byRel.get(r)!)).size) { out.used += count(there); refused.push(...there.map((r) => byRel.get(r)!)); continue; }
      let same = true;
      for (const r of there) if (!(same = await asSealed(r))) break;
      if (!same) { out.changed += count(there); continue; }
      out.encrypted += count(members) - count(there);
      for (const [i, r] of there.entries()) {
        if (there.length > 1 && !(await asSealed(r))) { out.changed += count(there.slice(i)); break; }
        // For good, like Lock: a readable copy in the trash would be one left behind.
        await app.vault.delete(byRel.get(r)!);
        out.encrypted += count([r]); gone.push(r);
        if (keys.has(r)) out.made.push(ids.get(r)!);
      }
    } catch (e) {
      const left = there.filter((r) => isThere(r) && !gone.includes(r));
      out.failed += count(left); refused.push(...left.map((r) => byRel.get(r)!));
      console.warn("[Stashpad] an encrypted file's readable copy couldn't be removed", kindOf(e));
    }
  }
  await dropEmptyFolders(app, at, gone);
  return { ...out, refused, waiting: held.size };
}

async function holds(session: SecureSession, refs: readonly SecureFileRef[], data: readonly { name: string; bytes: Uint8Array }[]): Promise<boolean> {
  for (const d of data) {
    let found = false;
    for (const r of refs) if (!found && r.size === d.bytes.length) { const b = await session.readFile(r.id); found = b.ok && sameBytes(b.value.data, d.bytes); }
    if (!found) return false;
  }
  return true;
}

/** The folders the files were in, when nothing at all is left in them. */
async function dropEmptyFolders(app: App, at: string, rels: readonly string[]): Promise<void> {
  const dirs = new Set<string>();
  for (const r of rels) for (let i = r.lastIndexOf("/"); i > 0; i = r.lastIndexOf("/", i - 1)) dirs.add(r.slice(0, i));
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
    if (d === "_attachments" || d === SECURE_TRASH_DIR) continue; // the secure folder's own
    try {
      const f = app.vault.getAbstractFileByPath(`${at}/${d}`);
      const l = await app.vault.adapter.list(`${at}/${d}`);
      if (f instanceof TFolder && !f.children.length && !l.files.length && !l.folders.length) await trashVaultFile(app, f);
    } catch { /* an empty folder stays */ }
  }
}

export interface MovedOut { moved: number; /** has notes under it that stay */ above: number; failed: number; stopped: boolean; /** the files written */ paths: string[] }
/** Write the notes `noteIds` into the folder `dest` ("" = the vault's top level) as
 *  ordinary files, and put the encrypted ones in the secure folder's trash. */
export async function moveOutOfSecure(app: App, session: SecureSession, noteIds: readonly string[], dest: string): Promise<MovedOut> {
  const out: MovedOut = { moved: 0, above: 0, failed: 0, stopped: false, paths: [] };
  const depth = (id: string): number => { let n = 0; const seen = new Set<string>(); for (let h = session.header(id); h && !seen.has(h.id); h = session.header(h.parent)) { seen.add(h.id); n++; } return n; };
  /** A name nothing has; with a history, one whose history file is free too. */
  const free = async (dir: string, name: string, history = false): Promise<string> => {
    const isFree = async (p: string): Promise<boolean> => !app.vault.getAbstractFileByPath(p) && !(await app.vault.adapter.exists(p));
    const dot = name.lastIndexOf("."), [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let i = 1; ; i++) { const p = `${dir ? `${dir}/` : ""}${i === 1 ? name : `${stem} ${i}${ext}`}`; if (await isFree(p) && (!history || await isFree(packedHistoryPath(p)))) return p; }
  };
  for (const id of [...noteIds].sort((a, b) => depth(b) - depth(a))) {
    if (!session.isOpen || session.isLocking) { out.stopped = true; break; }
    const written: TFile[] = [];
    try {
      const h = session.header(id);
      if (!h) { out.failed++; continue; }
      if (session.headerList().some((x) => x.parent === id)) { out.above++; continue; }
      const body = await session.readBody(id);
      if (!body.ok) throw new Error("unreadable");
      const from = importedFileOf(h)?.path ?? `${id}.md`;
      const isNote = /\.md$/i.test(from) && !(h.files ?? []).some((f) => f.name === nameOf(from));
      // In the folders it came in; a path that could lead anywhere else isn't followed.
      const dirs = from.split("/").slice(0, -1).filter((d) => d !== "_attachments");
      let dir = [...(dest ? [dest] : []), ...(dirs.every((d) => /^[^.\\:*?"<>|][^\\:*?"<>|]*$/.test(d)) ? dirs : [])].join("/");
      const clean = (name: string): string => name.replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/^\.+/, "") || id;
      // The history of each file is found by its name, so it's written after it,
      // with the name that one got.
      const names = new Set((h.files ?? []).map((f) => f.name));
      const ownerOf = (r: SecureFileRef): string | null => { const o = packedHistoryOwner(r.name); return o !== null && names.has(o) ? o : o !== null && isNote && /\.md$/i.test(o) ? "" : null; };
      const histories = (h.files ?? []).filter((r) => ownerOf(r) !== null), files = (h.files ?? []).filter((r) => ownerOf(r) === null);
      const hasHistory = (of: string): boolean => histories.some((r) => ownerOf(r) === of);
      const put = async (name: string, data: Uint8Array, history = false): Promise<string> => {
        if (holdsNoPlain(dir || dest)) throw new Error("the folder is secure now");
        if (dir && !(await app.vault.adapter.exists(dir))) await app.vault.createFolder(dir);
        const f = await app.vault.createBinary(await free(dir, clean(name), history), data.slice().buffer);
        written.push(f);
        if (!sameBytes(new Uint8Array(await app.vault.readBinary(f)), data)) throw new Error("not written intact");
        return f.name;
      };
      // An attached file can't get another name, or the note would show the one that
      // has it: the same file there already will do, else they get a folder of their own.
      const here = new Set<string>();
      if (isNote) for (const r of files) {
        const there = app.vault.getAbstractFileByPath(`${dir ? `${dir}/` : ""}${clean(r.name)}`), f = there ? await session.readFile(r.id) : null;
        if (!there || !f) continue;
        if (there instanceof TFile && f.ok && sameBytes(new Uint8Array(await app.vault.readBinary(there)), f.value.data)) here.add(r.id);
        else { dir = await free(dir, clean(nameOf(from).replace(/\.md$/i, ""))); here.clear(); break; }
      }
      const called = new Map<string, string>();
      for (const r of files) {
        if (here.has(r.id)) { called.set(r.name, clean(r.name)); continue; }
        const f = await session.readFile(r.id);
        if (!f.ok) throw new Error("unreadable");
        called.set(r.name, await put(r.name, f.value.data, hasHistory(r.name)));
      }
      // A file's own note has only its name in it, unless something was written there.
      if (isNote || body.value.trim() !== nameOf(from)) {
        // Its files are beside it now: links that had a folder in them, or a name two files had, follow.
        const shown = new Map(Object.entries(importedFileOf(h)?.shown ?? {}));
        const text = pointLinks(textFromNote(h, body.value, { write: serializeNote, read: (b) => splitForImport(b).fm }),
          (t) => { const n = called.get(shown.get(t) ?? t); return n === undefined || n === t ? null : n; });
        called.set("", await put(isNote ? nameOf(from) : `${nameOf(from)}.md`, new TextEncoder().encode(text), isNote && hasHistory("")));
      }
      // The last one added has the most, if there are several of one file.
      for (const r of [...histories].reverse()) {
        const f = await session.readFile(r.id);
        if (!f.ok) throw new Error("unreadable");
        await put(packedHistoryPath(called.get(ownerOf(r)!)!), f.value.data);
      }
      const v = session.saveIdOf(id), again = await session.readBody(id);
      if (!again.ok || again.value !== body.value || session.saveIdOf(id) !== v || session.header(id) !== h) throw new Error("changed meanwhile");
      const up = h.parent;
      await session.trashNotes([id]);
      out.moved++; out.paths.push(...written.map((f) => f.path));
      // The notes made for its folders go too, once nothing is left in them.
      for (let at = session.header(up); at; ) {
        const next = session.header(at.parent), one = at;
        const b = importedFileOf(one)?.path.endsWith("/") && !one.files?.length && !session.headerList().some((x) => x.parent === one.id) ? await session.readBody(one.id) : null;
        if (!b?.ok || b.value.trim() !== nameOf(importedFileOf(one)!.path)) break;
        await session.trashNotes([one.id]).catch(() => []);
        at = next;
      }
    } catch (e) {
      console.warn("[Stashpad] a note couldn't be moved out of a secure folder", kindOf(e));
      // Our own copies of this run: the encrypted note is still there.
      for (const f of written) { try { await app.vault.delete(f); } catch { /* stays */ } }
      if (!session.isOpen || session.isLocking) { out.stopped = true; break; }
      out.failed++;
    }
  }
  return out;
}
