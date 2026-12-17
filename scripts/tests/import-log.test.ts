// 0.660.0 (review lows L170, L331): "looks imported before" needs the same name
// AND a known, equal size, and a dropped folder never counts as a file.
import { ImportLog, type ImportLogEntry } from "../../src/import-log";
import { forgetPlainRecordsOf } from "../../src/secure-convert-run";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const log: any = new ImportLog({} as any, "x");
const e = (kind: string, originalName: string, size: number | null, folder = "A") => ({ ts: "", folder, kind, originalName, size, sourcePath: null, notePaths: [`${kind}-${size}`] });
log.entries = [e("md", "a.md", 10), e("file", "p.png", 5, "A/"), e("md", "old.md", null), e("folder", "a.md", null), e("folder", "a.md", 10)];
const hit = (...a: unknown[]): string | null => log.findDuplicate(...a)?.notePaths[0] ?? null;
__eq(hit("a.md", 10, "A"), "md-10", "same name and size: the file, not the folder of that name");
__eq([hit("a.md", 11, "A"), hit("old.md", 3, "A"), hit("a.md", null, "A"), hit("a.md", 10, "B")], [null, null, null, null], "another size, an unknown size, another folder: no match");
__eq([hit("p.png", 5, "A"), hit("a.md", 10)], ["file-5", "md-10"], "trailing slash, and no folder given");

// 0.711.0: a folder that became secure is forgotten in the import history, also when
// its file couldn't be read or saved at the time (as in link-log.test.ts).
(globalThis as any).window ??= globalThis;
const P = "x/import-log.jsonl";
const row = (name: string, folder: string, ts = "2026-12-01T00:00:00Z"): ImportLogEntry => ({ ts, folder, kind: "md", originalName: name, size: 1, sourcePath: null, notePaths: [`${folder}/${name}.md`] });
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const disk = () => {
  const files = new Map([[P, [row("Salary", "Secret"), row("Plan", "Other"), { ...row("From", "Other"), sourcePath: "Secret/in/From.md" }].map((e) => JSON.stringify(e)).join("\n") + "\nnot json\n"]]);
  const bad = { read: false, write: false };
  const no = (on: boolean): void => { if (on) throw new Error("EBUSY"); };
  const adapter = {
    exists: async (p: string) => files.has(p) || p === "x", mkdir: async () => { /* there */ },
    read: async (p: string) => { no(bad.read); return files.get(p)!; },
    write: async (p: string, t: string) => { no(bad.write); files.set(p, t); },
    append: async (p: string, t: string) => { files.set(p, (files.get(p) ?? "") + t); },
    list: async () => ({ files: [...files.keys()], folders: [] }),
  };
  const store = new Map<string, unknown>();
  const app = { vault: { adapter, getFiles: () => [] }, workspace: {}, loadLocalStorage: (k: string) => store.get(k) ?? null, saveLocalStorage: (k: string, v: unknown) => { if (v == null) store.delete(k); else store.set(k, v); } };
  const open = (): ImportLog => new ImportLog(app as never, "x");
  return { app, bad, files, store, open, log: open(), text: () => files.get(P) ?? "" };
};
const failed = (p: Promise<unknown>): Promise<boolean> => p.then(() => false, () => true);
const names = (l: ImportLog): string[] => l.recent().map((e) => e.originalName);
const secret = (t: { text(): string }): boolean => /Secret/.test(t.text());

{ // all well
  const t = disk();
  __eq([await failed(t.log.forgetFolder("Secret")), names(t.log), secret(t), t.store.size], [false, ["Plan"], false, 0], "gone from the list and the file");
  const was = t.text();
  __eq([await failed(t.log.forgetFolder("Secret")), t.text() === was, t.log.owes()], [false, true, false], "a second time: done already");
}
{ // the file can't be read
  const t = disk(); t.bad.read = true;
  await t.log.load();
  t.log.append(row("New", "Other")); t.log.append(row("Salary too", "Secret")); await settle();
  __eq([await failed(t.log.forgetFolder("Secret")), secret(t), names(t.log)], [true, true, ["New"]], "the caller is told the file still has it");
  t.bad.read = false;
  await t.log.load(); await settle();
  __eq([names(t.log), secret(t), t.text().trim().split("\n").length, t.log.owes()], [["New", "Plan"], false, 2, false], "the next good read does it, and keeps the rest, each once");
}
{ // more imports than it keeps, while the file wasn't read
  const t = disk(); t.bad.read = true; await t.log.load();
  for (let i = 0; i < 5001; i++) t.log.append(row(`n${i}`, "Other"));
  await settle();
  __eq([/Plan/.test(t.text()), /"n5000"/.test(t.text())], [true, true], "what wasn't read isn't overwritten, and the last one is saved too");
}
{ // read, but not saved
  const t = disk(); await t.log.load(); t.bad.write = true;
  __eq([await failed(t.log.forgetFolder("Secret")), secret(t), t.log.owes()], [true, true, true], "a save that failed is told too");
  t.bad.write = false;
  t.log.append(row("New", "Other")); await settle();
  __eq([secret(t), names(t.log), t.log.owes()], [false, ["New", "Plan"], false], "the next import saves it all");
}
for (const bad of ["", "read", "write"] as const) { // the caller, then a restart
  const t = disk(); if (bad) t.bad[bad] = true;
  const linkLog = { forgetFolder: async () => undefined };
  await forgetPlainRecordsOf({ app: t.app, importLog: t.log, linkLog, pluginPrivatePath: () => "x", manifest: {}, settings: {} } as never, "Secret");
  __eq([t.log.owes(), secret(t)], bad ? [true, true] : [false, false], `${bad || "all well"}: owed only while the file names it`);
  if (!bad) continue;
  t.files.set(P, t.text() + JSON.stringify(row("Later", "Secret", "9999")) + "\n"); // an import into it since
  t.bad[bad] = false;
  const next = t.open(); __eq(next.owes(), true, `${bad}: a restart still knows`);
  await next.load(); await settle();
  __eq([names(next), next.owes(), t.store.size], [["Later", "Plan"], false, 0], `${bad}: done at the next start, later imports stay`);
}
