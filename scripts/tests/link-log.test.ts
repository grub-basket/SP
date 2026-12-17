/* The link history while its file is still being read (0.696.0, T3188 and T3240). */
import { LinkLog, type LinkLogEntry } from "../../src/link-log";
import { indexAway } from "../../src/lock-records";
import { forgetPlainRecordsOf } from "../../src/secure-convert-run";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
declare const __assert: (ok: boolean, m: string) => void;

const old = ["a", "b"].map((n) => JSON.stringify({ id: n, ts: "2026-01-01T00:00:00.000Z", kind: "received", url: n, folder: "F", noteId: null, outcome: "opened" }));
const make = (): { log: LinkLog; file: () => string[]; release: () => void; fail: (on: boolean) => void } => {
  let text = old.join("\n") + "\n", failing = false;
  let release = (): void => { /* set below */ };
  const gate = new Promise<void>((r) => { release = r; });
  const adapter = {
    exists: async () => true, mkdir: async () => { /* there */ },
    read: async () => { await gate; if (failing) throw new Error("no"); return text; },
    write: async (_p: string, t: string) => { text = t; },
    append: async (_p: string, t: string) => { text += t; },
    rename: async () => { text = ""; },
  };
  const log = new LinkLog({ vault: { adapter } } as never, "x");
  return { log, release, fail: (on) => { failing = on; }, file: () => text.split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { url: string }).url) };
};
const entry = (url: string) => ({ kind: "received" as const, url, folder: "F", noteId: null, title: null, outcome: "opened" as const });
const settle = (): Promise<void> => new Promise((r) => { setTimeout(r, 5); });

{
  const t = make();
  const first = t.log.load();
  let second = false;
  void t.log.load().then(() => { second = true; });
  await settle();
  __eq(second, false, "a second caller waits for the same read");
  const id = t.log.append(entry("c"));
  t.log.update(id, { outcome: "undone" });
  t.log.setLimit(1);
  await settle();
  __eq(t.file(), ["a", "b", "c"], "nothing is rewritten before the history is read");
  t.release();
  await first; await settle();
  __eq(t.log.recent().map((e) => e.url), ["c", "b", "a"], "what came meanwhile is newest, once");
  __eq([t.file(), t.log.recent()[0].outcome], [["a", "b", "c"], "undone"], "the file keeps it all, with the amendment");
  t.log.append(entry("d"));
  await settle();
  __eq(t.file(), ["d"], "the limit counts from then on");
}
{
  const t = make();
  t.fail(true); t.release();
  await t.log.load();
  t.log.update(t.log.append(entry("c")), { outcome: "undone" });
  await settle();
  __eq(t.file(), ["a", "b", "c"], "a read that failed: the file is only added to");
  t.fail(false);
  await t.log.load(); await settle();
  __eq([t.log.recent().map((e) => e.url), t.file()], [["c", "b", "a"], ["a", "b", "c"]], "the next call reads it");
}

/* 0.696.4: what is forgotten or cleared while the file can't be read or saved. */
const row = (id: string, folder: string, title: string | null): LinkLogEntry => ({ id, ts: "x", kind: "received", url: id, folder, noteId: id, view: null, title, outcome: "opened" });
const disk = () => {
  const files = new Map([["x/link-log.jsonl", [row("1", "Secret", "Salary"), row("2", "Other", "Plan")].map((e) => JSON.stringify(e)).join("\n") + "\n"]]);
  const bad = { read: false, write: false, rename: false };
  const no = (on: boolean): void => { if (on) throw new Error("EBUSY"); };
  const adapter = {
    exists: async (p: string) => files.has(p) || p === "x", mkdir: async () => { /* there */ },
    read: async (p: string) => { no(bad.read); return files.get(p)!; },
    write: async (p: string, t: string) => { no(bad.write); files.set(p, t); },
    append: async (p: string, t: string) => { files.set(p, (files.get(p) ?? "") + t); },
    rename: async (p: string, to: string) => { no(bad.rename); files.set(to, files.get(p)!); files.delete(p); },
    list: async () => ({ files: [...files.keys()], folders: [] }),
  };
  const store = new Map<string, unknown>();
  const app = { vault: { adapter, getFiles: () => [] }, workspace: {}, loadLocalStorage: (k: string) => store.get(k) ?? null, saveLocalStorage: (k: string, v: unknown) => { if (v == null) store.delete(k); else store.set(k, v); } };
  return { app, bad, files, store, log: new LinkLog(app as never, "x"), text: () => files.get("x/link-log.jsonl") ?? "", all: () => [...files.values()].join("") };
};
const failed = (p: Promise<unknown>): Promise<boolean> => p.then(() => false, () => true);
const titles = (l: LinkLog): unknown[] => l.recent().map((e) => [e.folder, e.title]);
const away = indexAway([{ folder: "Secret", ids: ["1", "9"], paths: ["Secret/Salary.md"], titles: ["Salary"] }]);

for (const [what, forget, left] of [
  ["a folder", (l: LinkLog) => l.forgetFolder("Secret"), [["Other", "Plan"]]],
  ["a title", (l: LinkLog) => l.forgetTitles(away), [["Secret", null], ["Other", "Plan"], ["Secret", null]]],
] as const) {
  const t = disk();
  t.bad.read = true;
  await t.log.load();
  t.log.append({ ...row("9", "Secret", "Salary too") });
  __eq(await failed(forget(t.log)), true, `${what}: the caller is told the file still has it`);
  __assert(/Salary/.test(t.text()), `${what}: (it does)`);
  __assert(!/Salary/.test(JSON.stringify(t.log.recent())), `${what}: gone from the list at once`);
  t.bad.read = false;
  await t.log.load(); await settle();
  __eq(titles(t.log), left, `${what}: gone from what is read later`);
  __assert(!/Salary/.test(t.text()) && /Plan/.test(t.text()), `${what}: and from the file, which keeps the rest`);
  const again = t.text();
  __eq([await failed(forget(t.log)), t.text() === again], [false, true], `${what}: a second time: done already`);
}
{ // read, but not saved
  const t = disk();
  await t.log.load();
  t.bad.write = true;
  __eq([await failed(t.log.forgetFolder("Secret")), /Salary/.test(t.text())], [true, true], "a save that failed is told too");
  t.bad.write = false;
  t.log.append(row("3", "Other", null)); await settle();
  __assert(!/Salary/.test(t.text()) && t.text().trim().split("\n").length === 2, "the next link saves it all");
}
{ // asked for while the read is under way
  const t = disk();
  const l = t.log.load();
  await t.log.forgetFolder("Secret"); await l;
  __eq([titles(t.log), /Salary/.test(t.text())], [[["Other", "Plan"]], false], "a forget during the read counts");
}
{ // the caller, after a folder became secure: what's left is done at a later start (0.696.5)
  for (const bad of ["", "read", "write"] as const) {
    const t = disk();
    if (bad) t.bad[bad] = true;
    await forgetPlainRecordsOf({ app: t.app, linkLog: t.log, pluginPrivatePath: () => "x", manifest: {}, settings: {} } as never, "Secret");
    __eq([t.log.owes(), t.store.size, /Salary/.test(t.text())], bad ? [true, 1, true] : [false, 0, false], `${bad || "all well"}: owed only while the file names it`);
    if (!bad) continue;
    const later = { ...row("8", "Secret", null), ts: "9999" };
    t.files.set("x/link-log.jsonl", t.text() + JSON.stringify(later) + "\n"); // a link to it since
    const stuck = new LinkLog(t.app as never, "x"); // a restart, still failing
    await stuck.load(); await settle();
    __eq(stuck.owes(), true, `${bad}: still owed`);
    t.bad[bad] = false;
    const next = new LinkLog(t.app as never, "x");
    await next.load(); await settle();
    __eq([next.recent().map((e) => e.id), /Salary/.test(t.text()), next.owes(), t.store.size], [["8", "2"], false, false, 0], `${bad}: done by the next start's read, later links stay, nothing owed`);
  }
}
{ // done later in the same session
  const t = disk();
  t.bad.read = true;
  await failed(t.log.forgetFolder("Secret"));
  t.bad.read = false;
  await t.log.load(); await settle();
  __eq([t.log.owes(), t.store.size], [false, 0], "the next good read pays it");
  t.files.set("x/link-log.jsonl", JSON.stringify(row("7", "Secret", null)) + "\n");
  const next = new LinkLog(t.app as never, "x"); await next.load();
  __eq(next.recent().length, 1, "so the next start takes nothing more");
}
{ // "Clear log"
  const t = disk();
  t.bad.read = true;
  await t.log.load();
  __eq([await failed(t.log.clear()), t.files.size], [true, 1], "not read: clearing says it couldn't");
  __eq(await failed(t.log.forgetFolder("Secret")), true, "(a forget still owed)");
  t.bad.read = false; t.bad.rename = true;
  __eq([await failed(t.log.clear()), titles(t.log)], [true, [["Other", "Plan"]]], "not moved aside: says so, and the list stays");
  t.bad.rename = false;
  __eq([await t.log.clear(), titles(t.log), t.text()], [true, [], ""], "then it clears what was never shown");
  __eq([t.files.size, /Plan/.test(t.all()), /Salary/.test(t.all())], [2, true, false], "kept aside, without what was forgotten");
  __eq(await t.log.clear(), false, "nothing left to clear");
  const next = new LinkLog(t.app as never, "x"); await next.load();
  __eq(next.recent(), [], "nor after a restart");
}
{ // logged while it is being cleared
  const t = disk();
  await t.log.load();
  const c = t.log.clear(); for (let i = 0; i < 6; i++) await Promise.resolve();
  t.log.append(row("3", "Other", "New")); await c; await settle();
  __eq(t.log.recent().length, t.text().trim() ? t.text().trim().split("\n").length : 0, "the list and the file agree");
}
