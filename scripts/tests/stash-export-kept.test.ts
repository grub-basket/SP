// 0.660.1 (review low L147): importing one of your own exports keeps the file.
(globalThis as any).window ??= globalThis;
import { fakeApp } from "./fake-app";
import { zipSync } from "fflate";
import { processStashFile } from "../../src/commands/io-cmds";
import { isInExportFolder } from "../../src/export-folder";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const te = new TextEncoder();
const zip = (notes: Record<string, string>): Uint8Array => zipSync({
  "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: Object.keys(notes) })),
  ...Object.fromEntries(Object.entries(notes).map(([id, t]) => [`notes/${id}.md`, te.encode(t)])),
});
const good = zip({ r1: "---\nid: r1\nparent: __root__\n---\nhello\n" });

async function run(path: string, warnings = false) {
  const w = fakeApp(), app = w.app as any; w.mkdirs("D"); w.mkdirs(path.slice(0, path.lastIndexOf("/")));
  await app.vault.createBinary(path, good.buffer.slice(good.byteOffset, good.byteOffset + good.byteLength));
  const trashed: string[] = [], shown: any[] = [], quarantined: string[] = [];
  app.fileManager = { ...app.fileManager, trashFile: async (f: any) => { trashed.push(f.path); return true; } };
  if (warnings) { const c = app.vault.create; app.vault.create = async (p: string, t: string) => { if (p.endsWith(".md")) throw new Error("disk full"); return c.call(app.vault, p, t); }; }
  const view: any = {
    app, noteFolder: "D", render() { }, actionsForFile: () => [], log: { append: async () => { } },
    tree: { rebuild() { }, get: () => null, getChildren: () => [] },
    plugin: {
      settings: { exportFolder: "Backups" }, discoverStashpadFolders: () => ["D", "Backups/Team"], notifications: { show: (n: any) => shown.push(n) },
      importService: { bundleOptions: () => ({ stripReserved: true, skipUnchanged: true }), claimStash: () => true, releaseStash() { }, clearPendingEncrypted() { }, keepPartialImport: async (f: any) => { quarantined.push(f.path); } },
    },
  };
  await processStashFile(view, app.vault.getAbstractFileByPath(path));
  return { trashed, quarantined, kinds: shown.map((n) => n.kind), kept: /export file was kept/.test(shown[0]?.message ?? "") };
}
__eq(await run("D/_exports/a.stash"), { trashed: [], quarantined: [], kinds: ["success"], kept: true }, "an export is kept, and the message says so");
__eq((await run("D/Backups/a.stash")).trashed, [], "a renamed export folder too");
__eq(await run("D/a.stash"), { trashed: ["D/a.stash"], quarantined: [], kinds: ["success"], kept: false }, "any other bundle goes to the trash as before");
__eq(await run("D/_exports/a.stash", true), { trashed: [], quarantined: [], kinds: ["warning"], kept: true }, "a partial import of an export: warned, not moved");
__eq((await run("D/a.stash", true)).quarantined, ["D/a.stash"], "of another bundle: moved as before");
__eq((await run("Backups/Team/a.stash")).trashed, ["Backups/Team/a.stash"], "a Stashpad inside a folder of that name: not an export");
__eq([isInExportFolder("D/Exports/a.stash", "./exports/x", ["D"]), isInExportFolder("D/sub/exports/a.stash", "exports", ["D"])], [true, false], "other spelling; not any folder of that name");
__eq([isInExportFolder("_exports.stash", "", ["D"]), isInExportFolder("D/my_exports/a.stash", "", ["D"]), isInExportFolder("D/_exports/xv-1/a.stash", "", ["D"])], [false, false, true], "whole folder names only, nested ones too");
