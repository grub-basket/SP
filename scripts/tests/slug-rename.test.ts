/* 0.712.0: the automatic rename after a title change, when the note was deleted or locked
 * and brought back while it waited: it stays in its folder, and only the same note is renamed. */
(globalThis as any).window ??= globalThis;
if (!(globalThis as any).window.localStorage) Object.defineProperty((globalThis as any).window, "localStorage", { value: { getItem: () => null, setItem: () => undefined }, configurable: true });
import { liveVault, note } from "./live-vault";
import { StashpadView } from "../../src/view";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const due: { ms: number; fn: () => void }[] = [];
const WAS = "S/old-title-a2b3c4.md", NEW = "S/New-Title-a2b3c4.md";
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const world = () => {
  const v = liveVault(), x: any = Object.create(StashpadView.prototype);
  const text = (id = "a2b3c4", more = {}): string => note({ id, parent: "__root__", ...more }, "New title\n![[pic.png]]\n");
  const own = { app: v.app, noteFolder: "S", slugDebouncers: new Map(), attachmentDebouncers: new Map(), log: { append: async () => undefined }, tree: { get: () => undefined, getChildren: () => [] },
    plugin: { settings: {}, secureFolderOf: () => null, markLinkersQuiet: () => undefined }, writesBlockedHere: () => false, extractAttachments: () => ["pic.png"] };
  for (const [k, value] of Object.entries(own)) Object.defineProperty(x, k, { value, writable: true, configurable: true });
  v.app.vault.cachedRead = v.app.vault.read;
  const old = v.put(WAS, text());
  return { v, x, old, text, all: (): string[] => v.app.vault.getMarkdownFiles().map((f: any) => f.path),
    /** What a delete does to the file object, and an Undo to the path. */
    gone: (): void => { v.remove(WAS); old.parent = null; }, fire: async (): Promise<void> => { for (const d of due.splice(0)) d.fn(); await settle(); } };
};
(globalThis as any).__debounce = (fn: () => void, ms: number) => { const d: any = () => { due.push({ ms, fn }); }; d.cancel = () => undefined; return d; };
try {
  { const w = world(); w.x.scheduleSlugRename(w.old); __eq([due[0].ms, (await w.fire(), w.all())], [30000, [NEW]], "a title change renames the file"); }
  { const w = world(); w.x.scheduleSlugRename(w.old); w.gone(); w.v.put(WAS, w.text()); await w.fire(); __eq(w.all(), [NEW], "deleted and brought back while it waited: renamed in its folder"); }
  { const w = world(); w.x.scheduleSlugRename(w.old); w.gone(); await w.fire(); __eq(w.all(), [], "gone: nothing happens"); }
  { const w = world(); w.x.scheduleSlugRename(w.old); w.gone(); w.v.put(WAS, w.text("zzzzzz")); await w.fire(); __eq(w.all(), [WAS], "another note is there now: left alone"); }
  { const w = world(); w.x.scheduleSlugRename(w.old); w.gone(); w.v.put(WAS, w.text()); w.v.staleCache.set(WAS, undefined); await w.fire(); __eq(w.all(), [WAS], "one Obsidian hasn't read: left alone"); }
  { const w = world(); w.v.move(WAS, "T/old-title-a2b3c4.md"); w.x.scheduleSlugRename(w.old); await w.fire(); __eq(w.all(), ["T/New-Title-a2b3c4.md"], "moved: renamed where it is"); }
  {
    const w = world(); w.x.scheduleSlugRename(w.old); const read = w.v.app.vault;
    read.cachedRead = async (f: any) => { const t = w.v.text(f.path); w.gone(); return t; };
    await w.fire(); __eq(w.all(), [], "deleted while it's read: nothing happens");
  }
  { const w = world(); w.gone(); __eq([await w.x.reslugFile(w.old, "New title", "a2b3c4"), w.all()], [null, []], "a save with a dead file renames nothing"); }
  { const w = world(); w.gone(); w.v.put(WAS, w.text()); __eq([await w.x.reslugFile(w.old, "New title", "a2b3c4"), w.all()], [NEW, [NEW]], "and the one that's there in its folder"); }
  for (const [id, same] of [["a2b3c4", true], ["zzzzzz", false]] as const) { // a file name that has no id in it, so only its properties tell
    const w = world(), path = "S/old title.md"; w.gone(); const was = w.v.put(path, w.text()); w.v.remove(path); (was as any).parent = null; w.v.put(path, w.text(id));
    const to = await w.x.reslugFile(was, "New title", "a2b3c4"); __eq([to !== null, w.all().includes(path)], [same, !same], same ? "the same note is renamed" : "but not another note that is there now");
  }
  for (const gone of [false, true]) { // 0.712.2: so does the log entry for an edit from elsewhere
    const w = world(), log: any[] = []; w.x.externalEditDebouncers = new Map(); w.x.log = { append: async (e: any) => { log.push([e.id, e.payload.path]); } };
    w.x.logExternalEdit(w.old); if (gone) w.gone(); await w.fire(); __eq([log, w.x.externalEditDebouncers.size], [gone ? [] : [["a2b3c4", WAS]], 0], gone ? "locked or deleted meanwhile: not named in the log" : "an edit from elsewhere is logged");
  }
  // The list of attachments waits too.
  for (const id of ["a2b3c4", "zzzzzz"]) {
    const w = world(); w.x.scheduleAttachmentSync(w.old); w.gone(); w.v.put(WAS, w.text(id)); await w.fire();
    __eq(w.v.fm(WAS).attachments, id === "a2b3c4" ? ["[[pic.png]]"] : undefined, "attachments: written into the note that is there, if it's the same");
  }
} finally { delete (globalThis as any).__debounce; }
