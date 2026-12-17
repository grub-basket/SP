/** 0.685.1 (L249): unsent drafts of password-protected folders are encrypted in
 *  the settings file. In memory a draft is readable whenever its folder's key is
 *  open, so the composer, the Drafts window and the sync merge work on it as on
 *  any other; only what's written to disk is sealed (SettingsStore.saveCore asks
 *  `seal`). A draft whose key isn't open stays sealed in memory too: its text is
 *  "" and `sealed` holds the rest.
 *
 *  A sealed draft keeps in the clear what merging needs: id, folder, times,
 *  device, kind and the edited note's id. Everything with words in it (text, the
 *  note being edited, reply and origin titles) is inside. Pure: keys come in. */
import { openJson, sealJson } from "./stash-crypto";
import type { ComposerDraft } from "./types";

export type DraftMap = Record<string, ComposerDraft>;
/** The key of a folder's drafts. "none": the folder isn't protected. "closed": it
 *  is (or was, and its key file is missing), and nothing can be encrypted now. */
export type DraftKey = { state: "none" } | { state: "closed"; keyId?: string } | { state: "open"; keyId: string; dek: Uint8Array };

const what = (id: string, keyId: string): string => `stashpad-draft\0${id}\0${keyId}`;

async function sealDraft(d: ComposerDraft, keyId: string, dek: Uint8Array): Promise<ComposerDraft> {
  const inside = { folder: d.folder, text: d.text, edit: d.edit, replyTo: d.replyTo ?? null, origin: d.origin };
  const data = await sealJson(inside, dek, what(d.id, keyId));
  return {
    id: d.id, folder: d.folder, text: "", created: d.created, modified: d.modified, device: d.device, kind: d.kind,
    ...(d.edit ? { edit: { id: d.edit.id, path: "", title: "", openMd: "" } } : {}),
    replyTo: null, ...(d.kept ? { kept: true as const } : {}), sealed: { keyId, data },
  };
}

/** Null when it won't open (another key, or damaged). */
async function openDraft(d: ComposerDraft, dek: Uint8Array): Promise<ComposerDraft | null> {
  // `readable` is only ever on a readable one: here somebody else put it there.
  const { sealed, readable: _not, ...rest } = d;
  if (!sealed) return d;
  const p = await openJson(sealed.data, dek, what(d.id, sealed.keyId)) as Pick<ComposerDraft, "folder" | "text" | "edit" | "replyTo" | "origin"> | null;
  if (typeof p?.text !== "string") return null;
  // The folder was renamed while it was sealed: the notes it names moved along.
  const at = (path: string): string => path.startsWith(`${p.folder}/`) ? d.folder + path.slice(p.folder.length) : path;
  return {
    ...rest, text: p.text,
    ...(p.edit ? { edit: { ...p.edit, path: at(p.edit.path) } } : {}),
    replyTo: p.replyTo ? { ...p.replyTo, path: at(p.replyTo.path) } : null,
    ...(p.origin !== undefined ? { origin: p.origin } : {}),
  };
}

/** The same words: only where it belongs, its times or its links moved. */
const sameWords = (a: ComposerDraft, b: ComposerDraft): boolean =>
  a.text === b.text && a.kind === b.kind && a.edit?.id === b.edit?.id && a.edit?.openMd === b.edit?.openMd;

export class DraftSealer {
  /** A readable draft → its sealed form, so an unchanged draft is written the
   *  same way each time (drafts are replaced when they change, never edited). */
  private forms = new WeakMap<ComposerDraft, ComposerDraft>();
  /** 0.685.3: the last few versions of each draft that have a form. A draft whose
   *  folder or note was renamed is a new object; with the key closed it can't be
   *  encrypted again, so it goes on with the form of the same words. */
  private recent = new Map<string, ComposerDraft[]>();
  /** `keyById`: the key with that id, when some folder here has it open. */
  constructor(private keyFor: (folder: string) => DraftKey, private keyById: (keyId: string) => Uint8Array | null = () => null) {}

  private remember(d: ComposerDraft, form: ComposerDraft): void {
    this.forms.set(d, form);
    this.recent.set(d.id, [...(this.recent.get(d.id) ?? []).filter((x) => x !== d), d].slice(-3));
  }
  private form(d: ComposerDraft): ComposerDraft | undefined {
    const own = this.forms.get(d);
    if (own) return own;
    const same = (this.recent.get(d.id) ?? []).slice().reverse().find((x) => sameWords(x, d));
    const f = same && this.forms.get(same);
    return f && { ...f, folder: d.folder, created: d.created, modified: d.modified, ...(d.kept ? { kept: true as const } : {}) };
  }

  /** The sealed form already worked out for `d`, if it's right to write it now. */
  private ready(d: ComposerDraft, key: DraftKey): ComposerDraft | undefined {
    const f = this.form(d);
    if (!f || f.sealed?.keyId === d.readable) return undefined;
    // 0.685.4: no key here isn't "encryption was removed" (`release` says that):
    // the folder was deleted and a new one has its name, or it moved away.
    return key.state !== "open" || f.sealed?.keyId === key.keyId ? f : undefined;
  }

  /** 0.685.3: `erased` keys are gone on purpose. `was`: folder → its key before.
   *  Their drafts are marked as readable, and as a newer version than the encrypted
   *  one, which another device may still hold and write. */
  release(map: DraftMap, erased: ReadonlySet<string>, was: ReadonlyMap<string, string>): DraftMap {
    return Object.fromEntries(Object.entries(map).map(([id, d]) => {
      const key = d && !d.sealed ? this.form(d)?.sealed?.keyId ?? was.get(d.folder) : undefined;
      return [id, key && erased.has(key) ? { ...d, readable: key, modified: (d.modified ?? 0) + 1 } : d];
    }));
  }

  /** What to write for `map`, from the forms already worked out (see `seal`). */
  formOf(map: DraftMap | undefined): DraftMap | undefined {
    if (!map) return map;
    let out: DraftMap | null = null;
    for (const [id, d] of Object.entries(map)) {
      const f = d?.sealed ? undefined : d && this.ready(d, this.keyFor(d.folder));
      if (f) (out ??= { ...map })[id] = f;
    }
    return out ?? map;
  }

  /** What to write for `map`: drafts of folders whose key is open, sealed.
   *  `copy`: not the live drafts (a backup's, one being restored). */
  async seal(map: DraftMap | undefined, opts: { copy?: boolean } = {}): Promise<DraftMap | undefined> {
    for (const d of Object.values(map ?? {})) {
      if (!d || d.sealed) continue;
      const key = this.keyFor(d.folder);
      if (key.state !== "open") continue;
      try {
        if (d.readable === key.keyId || this.forms.get(d)?.sealed?.keyId === key.keyId) continue;
        const form = await sealDraft(d, key.keyId, key.dek);
        if (opts.copy) this.forms.set(d, form); else this.remember(d, form);
      } finally { key.dek.fill(0); }
    }
    // Drafts that are gone needn't be remembered.
    if (map && !opts.copy) for (const id of [...this.recent.keys()]) if (!map[id]) this.recent.delete(id);
    return this.formOf(map);
  }

  /** `map` with every sealed draft whose key is open made readable. The same
   *  object when there was none. */
  async open(map: DraftMap): Promise<DraftMap> {
    let out: DraftMap | null = null;
    for (const [id, d] of Object.entries(map)) {
      if (!d?.sealed) continue;
      // 0.685.4: the folder may have left the one whose key this is.
      const key = this.keyFor(d.folder), own = key.state === "open" && key.keyId === d.sealed.keyId ? key.dek : null;
      if (key.state === "open" && !own) key.dek.fill(0);
      const dek = own ?? this.keyById(d.sealed.keyId);
      if (!dek) continue;
      const plain = await openDraft(d, dek);
      dek.fill(0);
      if (!plain) continue;
      this.remember(plain, d);
      (out ??= { ...map })[id] = plain;
    }
    return out ?? map;
  }

  /** The merge keeps ours when both sides have the same version of a draft. Of
   *  those, take what only one side has: the readable text, and the sealed form
   *  (so a device that can't encrypt doesn't write readable text over it). */
  settle(ours: DraftMap | undefined, theirs: DraftMap): DraftMap | undefined {
    let out: DraftMap | null = null;
    for (const [id, o] of Object.entries(ours ?? {})) {
      const t = theirs[id];
      if (!t || !o || t === o || t.modified !== o.modified || t.folder !== o.folder) continue;
      if (t.sealed && !o.sealed) { if (!this.forms.has(o)) this.remember(o, t); }
      else if (o.sealed && !t.sealed) { if (!this.forms.has(t)) this.remember(t, o); (out ??= { ...ours })[id] = t; }
    }
    return out ?? ours;
  }
}

/** Drafts that can't be read now, per folder. */
export function lockedDrafts(map: DraftMap | undefined, folder?: string): Map<string, ComposerDraft[]> {
  const out = new Map<string, ComposerDraft[]>();
  for (const d of Object.values(map ?? {})) {
    if (d?.sealed && (!folder || d.folder === folder)) out.set(d.folder, [...(out.get(d.folder) ?? []), d]);
  }
  return out;
}
