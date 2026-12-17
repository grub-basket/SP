// 0.692.3 (T3203): what a lock leaves in Stashpad's own record files.
import { actionLogWithout, indexAway, linkLogWithout, LockRecords, loggedPathsOf, noticeWithout, stateWithout, type LockedAway } from "../../src/lock-records";
import { LinkLog, linkedNoteCovered } from "../../src/link-log";

import { ImportLog } from "../../src/import-log";
declare const __eq: (a: unknown, b: unknown, m?: string) => void;
declare const __assert: (c: unknown, m?: string) => void;

const away: LockedAway = { folder: "Work", ids: ["42", "abc"], paths: ["Work/salary-plan-42.md", "Work/kid-abc.md", "Work/_attachments/scan.png"], titles: ["Salary plan", "Kid"] };
const only = indexAway([away]);
const jl = (...v: unknown[]): string => v.map((x) => JSON.stringify(x)).join("\n") + "\n";
const rows = (t: string | null): any[] => (t ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l));

// Action log: entries stay, the names go. An unquoted digit id counts.
const log = jl(
  { ts: "1", type: "rename", id: 42, payload: { from: "Work/first-name-42.md", to: "Work/salary-plan-42.md" } },
  { ts: "2", type: "parent_change", id: "42", payload: { from: "p1", to: "p2" } },
  { ts: "3", type: "attachment_add", id: "__root__", payload: { path: "Work/_attachments/scan.png", name: "scan.png", size: 3 } },
  { ts: "4", type: "reply_link", id: "other", payload: { path: "Work/other.md", replyTo: "[[Work/salary-plan-42|Salary]]", was: null } },
  { ts: "5", type: "edit", id: "other", payload: { path: "Work/other.md" } },
  { ts: "6", type: "archive", id: "abc", payload: { to: "Work/archive", encrypted: true } },
  { ts: "7", type: "delete", id: "other", payload: { attachmentsRemoved: ["Work/_attachments/scan.png", "x.png"] } },
) + "not json\n";
const out = actionLogWithout(log, only) ?? "";
for (const w of ["salary", "Salary", "first-name", "scan.png"]) __assert(!out.includes(w), `action log: no "${w}"`);
const r = rows(out.replace("not json\n", ""));
__eq(r.length, 7, "every entry stays");
__eq([r[0].id, r[0].ts, r[0].type], [42, "1", "rename"], "with its id, time and type");
__eq(r[1].payload, { from: "p1", to: "p2" }, "parent ids stay");
__eq(r[4].payload.path, "Work/other.md", "another note's path stays");
__eq(r[5].payload.to, "Work/archive", "the folder an archive went to stays");
__eq(r[6].payload.attachmentsRemoved.length, 2, "the count stays");
__assert(out.endsWith("not json\n"), "a line that isn't JSON stays");
__eq(actionLogWithout(out, only), null, "a second run changes nothing");
__eq(loggedPathsOf(log, indexAway([{ ...away, ids: ["42"] }])), ["Work/first-name-42.md", "Work/salary-plan-42.md"], "earlier names are found");

__eq(JSON.parse(stateWithout(JSON.stringify({ 42: { parent: null, path: "Work/salary-plan-42.md" }, o: { parent: null, path: "Work/o.md" } }), only) ?? "{}"), { o: { parent: null, path: "Work/o.md" } }, "state: only the locked notes go");
__eq(stateWithout("{broken", only), null, "a damaged state file is left alone");

const links = jl({ id: "a", url: "u", folder: "Work", noteId: "42", title: "Salary plan" }, { id: "b", url: "v", folder: "Work", noteId: "o", title: "Other" });
__eq(rows(linkLogWithout(links, only)).map((e) => [e.url, e.title]), [["u", null], ["v", "Other"]], "link log: title gone, link kept");

// Notices.
const a = indexAway([away]);
const n = (message: string, o: object = {}): any => ({ id: 1, ts: 1, message, kind: "info", category: "system", affectedIds: [], affectedPaths: [], folder: "Work", ...o });
const msg = (message: string, o?: object): string => noticeWithout(n(message, o), a).message;
__eq(msg(`Saved "Old "quoted" title"`, { affectedIds: ["42"] }), "Saved a locked note", "a notice by id loses what it quotes");
__eq(msg("Locked “Salary plan” (2 notes)."), "Locked a locked note (2 notes).", "the lock's own, found by its title");
__eq(msg("Locked “Salary plans for all” (2 notes)."), "Locked “Salary plans for all” (2 notes).", "another title that starts the same stays");
__eq(msg("Locked “Salary plan”.", { folder: "Home" }), "Locked “Salary plan”.", "another folder's notice stays");
__eq(msg(`Saved "Other"`, { affectedIds: ["o"] }), `Saved "Other"`, "a notice about another note stays");
// 0.692.4: the title after a tab's name, after a rename, and beside another note's id.
const said = (message: string, o?: object): void => __assert(!/Salary|Old name|salary/.test(msg(message, o)), `no name left in: ${message}`);
said("Opened **Showcase — Salary plan** from a link.");
said("Stashpad link copied — Salary plan.", { folder: undefined });
said("Stashpad link copied — Showcase — Salary plan.", { folder: undefined });
said("Opened **Showcase — Old name** from a link.", { affectedIds: ["42"] });
said("Stashpad link copied: “Showcase — Old name”.", { affectedIds: ["42"] });
said('Forked "Salary plan" → "Salary plan" (1 file)', { affectedIds: ["o", "42"] });
said('Reparented "Other" → "Salary plan"', { affectedIds: ["o"], open: { folder: "Work", id: "42" } });
said('Restored "salary-plan-42" to Work/.');
__eq(msg("Nothing about the Salary plan. Really."), "Nothing about the Salary plan. Really.", "plain words stay");
const p = noticeWithout(n("Moved files", { affectedPaths: ["Work/salary-plan-42.md", "Work/o.md"], affectedIds: ["42"] }), a);
__eq([p.affectedPaths, p.affectedIds, p.folder], [["Work/o.md"], ["42"], "Work"], "paths go, ids and folder stay");
const same = n("Nothing to do"); __assert(noticeWithout(same, a) === same, "an unrelated notice is the same object");

// 0.692.6: notes with a similar title, or the same one. Nothing of theirs goes.
const week = indexAway([{ folder: "Work", ids: ["12"], paths: ["Work/weekly-status-meeting-week-12.md"], titles: ["Weekly status meeting, week 12", "Meeting notes", "lock"] }]);
const wk = (message: string, o?: object): string => noticeWithout(n(message, o), week).message;
const stays = (message: string, o?: object): void => { const r = n(message, o); __assert(noticeWithout(r, week) === r, `left alone: ${message}`); };
for (const folder of ["Work", undefined]) {
  stays("Skipped “Weekly status meeting, week 13” → next on Monday.", { folder, affectedIds: ["13"] });
  stays("Skipped “Weekly status meeting, week 13” → next on Monday.", { folder });
  stays("Saved “Meeting notes”", { folder, affectedIds: ["13"] });
  stays("Break's over. Press play to start on **Meeting notes**.", { folder, open: { folder: "Work", id: "13" } });
  stays('Saved "Meeting notes for May"', { folder });
  stays("Opened **Showcase — Meeting notes for May** from a link.", { folder });
  __eq(wk("Skipped “Weekly status meeting, week 12” → next on Monday.", { folder }), "Skipped a locked note → next on Monday.", "the locked one's goes");
}
__eq(wk("✂️ Cut 1 note\n• **Weekly status meeting, w…**"), "✂️ Cut 1 note\n• a locked note", "one the notice cut short is found by its start");
stays("✂️ Cut 1 note\n• **Weekly status report, we…**");
stays('Reparented "Other" → "Meeting notes"', { affectedIds: ["o"] }); // an old notice with one id and two names
const once = noticeWithout(n("Saved “x” (Weekly status meeting, week 12)", { affectedIds: ["12"] }), week);
__eq(once.message, "Saved a locked note (a locked note)", "also outside the quotes");
__assert(noticeWithout(once, week) === once, "a second pass, with a note called “lock”, changes nothing");
// A whole folder locked at once: every notice against every name took seconds.
const many = Array.from({ length: 20000 }, (_, i) => `Note number ${i} of a big folder`);
const big = indexAway([{ folder: "Work", ids: ["0"], paths: many.map((t) => `Work/${t}.md`), titles: many }]);
const t0 = Date.now();
for (let i = 0; i < 5000; i++) {
  const r = n(`Saved “Other ${i}” and “Note number ${i} of a small folder”`, i % 2 ? { affectedIds: ["0"] } : {});
  if ((noticeWithout(r, big) === r) !== !(i % 2)) __assert(false, "only those about the locked note change");
}
__assert(Date.now() - t0 < 1000, `5,000 notices against 20,000 names: ${Date.now() - t0} ms`);

// 0.692.4: a copy of the folder holds notes with the same ids. Its records stay.
const two = indexAway([away], new Map([["42", ["Copy/salary-plan-42.md"]]]));
const inCopy = { id: "c", url: "u", folder: "Copy", noteId: "42", title: "Salary plan" };
__eq(linkLogWithout(jl(inCopy), two), null, "the copy's link keeps its title");
__eq(rows(linkLogWithout(jl({ ...inCopy, folder: "Old" }), two))[0].title, null, "a folder the note left: cleared");
__eq(rows(linkLogWithout(jl(inCopy), only))[0].title, null, "no note there any more: cleared");
__eq(rows(linkLogWithout(jl({ ...inCopy, folder: "" }), two))[0].title, null, "no folder: cleared");
__eq(noticeWithout(n("Saved “Salary plan”", { folder: "Copy", affectedIds: ["42"] }), two).message, "Saved “Salary plan”", "the copy's notice stays");
__eq(noticeWithout(n("Saved “Salary plan”", { affectedIds: ["42"] }), two).message, "Saved a locked note", "the locked one's goes");
__eq(stateWithout(JSON.stringify({ 42: { parent: null, path: "Copy/salary-plan-42.md" } }), two), null, "the copy's row stays");
__eq(stateWithout(JSON.stringify({ 42: { parent: null, path: "Work/salary-plan-42.md" } }), two), "{}", "the locked one's row goes");
const copyLog = jl({ type: "rename", id: "42", payload: { from: "Copy/first.md", to: "Copy/salary-plan-42.md", name: "x" } });
__eq([actionLogWithout(copyLog, two), loggedPathsOf(copyLog, two)], [null, []], "the copy's log entry stays");
const both = indexAway([away, { folder: "Copy", ids: ["42"], paths: ["Copy/salary-plan-42.md"], titles: [] }], new Map());
__eq(stateWithout(JSON.stringify({ 42: { parent: null, path: "Copy/salary-plan-42.md" } }), both), "{}", "both copies locked: gone");

// 0.692.5: files that went without a note (a whole folder, a companion on its own).
const raw = indexAway([{ folder: "Private", ids: [], paths: ["Private/tax return.pdf", "Private/sub/notes.txt"], titles: [] }]);
const rawLog = jl({ type: "attachment_add", id: "__root__", payload: { path: "Private/tax return.pdf", name: "tax return.pdf", size: 1 } }, { type: "attachment_add", id: "__root__", payload: { path: "Home/notes.txt", name: "notes.txt", size: 1 } });
__eq(rows(actionLogWithout(rawLog, raw)).map((e) => [e.payload.path, e.payload.name]), [["a locked note", "a locked note"], ["Home/notes.txt", "notes.txt"]], "only the locked folder's files lose their name");
__eq(noticeWithout(n("Attached “tax return.pdf”", { folder: "Private", affectedPaths: ["Private/tax return.pdf"] }), raw).message, "Attached a locked note", "a notice about one by its path");

// Recent links: covered where the note is now.
const at = (path: string, covered: boolean): { path: string; covered: boolean } => ({ path, covered });
__eq(linkedNoteCovered("Work", [at("Work/a.md", true)]), true, "covered in its folder");
__eq(linkedNoteCovered("Work", [at("Moved/a.md", true)]), true, "moved, then covered");
__eq(linkedNoteCovered("Work", [at("Work/a.md", false), at("Copy/a.md", true)]), false, "only the copy is covered");
__eq(linkedNoteCovered("Work", [at("Work/sub/a.md", true)]), true, "below the folder");
__eq(linkedNoteCovered("Work", []), false, "gone");

// The whole pass.
const files = new Map<string, string>([["d/log.jsonl", log], ["d/link-log.jsonl", links], ["d/link-log-cleared-1.jsonl", links], ["d/state.json", "{}"], ["Work/first-name-42.md", "someone else's now"]]);
const writes: string[] = [];
const adapter: any = {
  exists: async (f: string) => files.has(f) || f === "d", read: async (f: string) => { if (!files.has(f)) throw new Error("ENOENT"); return files.get(f); },
  write: async (f: string, t: string) => { writes.push(f); files.set(f, t); }, mkdir: async () => undefined,
  process: async (f: string, fn: (t: string) => string) => { writes.push(f); files.set(f, fn(files.get(f)!)); return ""; },
  list: async () => ({ files: [...files.keys()].filter((f) => f.startsWith("d/")), folders: [] }),
};
const g = globalThis as any; g.window ??= globalThis;
let seen: any = null;
const linkLog = new LinkLog({ vault: { adapter } } as any, "d");
// 0.712.2: the import history has the file a note came from, and its path.
const entry = (kind: string, originalName: string, ...notePaths: string[]) => ({ ts: "", folder: "Work", kind, originalName, size: 1, sourcePath: `Inbox/${originalName}`, notePaths });
files.set("d/import-log.jsonl", [entry("md", "Salary plan.md", "Work/salary-plan-42.md"), entry("folder", "Papers", "Work/salary-plan-42.md", "Work/b-7.md"), entry("md", "b.md", "Work/b-7.md")].map((e) => JSON.stringify(e)).join("\n") + "\n");
const imports = new ImportLog({ vault: { adapter }, loadLocalStorage: () => null, saveLocalStorage: () => undefined } as any, "d");
const rec = new LockRecords({ adapter, dir: () => "d", notesNow: () => new Map([["42", ["Work/salary-plan-42.md"]]]), linkLog: () => linkLog, importLog: () => imports, notifications: { rewriteHistory: (f: any) => { seen = f(n("Saved \"x\"", { affectedIds: ["abc"] })); } } as any });
rec.add(away);
await rec.flush();
__assert(!/salary|Salary/.test(files.get("d/log.jsonl")! + files.get("d/link-log.jsonl")! + files.get("d/link-log-cleared-1.jsonl")!), "no file names it");
__eq(linkLog.recent().map((e) => e.title), ["Other", null], "the list in memory too");
__eq(files.get("d/import-log.jsonl")!.trim().split("\n").map((l) => JSON.parse(l)).map((e) => [e.originalName, e.sourcePath, e.notePaths]), [["a locked note", null, []], ["Papers", "Inbox/Papers", ["Work/b-7.md"]], ["b.md", "Inbox/b.md", ["Work/b-7.md"]]], "the import history: the import stays, without the name");
__eq([/salary/i.test(JSON.stringify(imports.recent())), imports.findDuplicate("Salary plan.md", 1, "Work")], [false, null], "in memory too");
__eq(seen?.message, "Saved a locked note", "notices are cleared");
__assert(!writes.includes("d/state.json"), "a file with nothing to change isn't written");
const before = writes.length;
rec.add(away); await rec.flush();
__eq(writes.length, before, "a second lock of the same note writes nothing");
// 0.696.4: the link history can't be read: said, without naming the note.
const told: any[] = [];
const stuck = new LinkLog({ vault: { adapter: { ...adapter, read: async () => { throw new Error("EBUSY"); } } } } as any, "d");
const rec2 = new LockRecords({ adapter, dir: () => "d", notesNow: () => new Map(), linkLog: () => stuck, importLog: () => imports, notifications: { rewriteHistory: () => undefined, show: (o: any) => { told.push(o); } } as any });
rec2.add(away); await rec2.flush();
__eq([told.length, told[0]?.kind, /salary/i.test(told[0]?.message ?? "")], [1, "warning", false], "a link history that stays as it was is said");

// 0.712.2: so is an import history that can't be read, and a later read loses the name.
{
  let bad = true; const text = JSON.stringify(entry("md", "Salary plan.md", "Work/salary-plan-42.md")) + "\n"; files.set("d/import-log.jsonl", text); told.length = 0;
  const log = new ImportLog({ vault: { adapter: { ...adapter, read: async (f: string) => { if (bad) throw new Error("EBUSY"); return adapter.read(f); } } }, loadLocalStorage: () => null, saveLocalStorage: () => undefined } as any, "d");
  const r = new LockRecords({ adapter, dir: () => "d", notesNow: () => new Map(), linkLog: () => linkLog, importLog: () => log, notifications: { rewriteHistory: () => undefined, show: (o: any) => { told.push(o); } } as any });
  r.add(away); await r.flush(); __eq([told.length, /salary/i.test(told[0]?.message ?? ""), files.get("d/import-log.jsonl")], [1, false, text], "said");
  bad = false; await log.load(); await new Promise((done) => setTimeout(done, 5)); __eq([/salary/i.test(files.get("d/import-log.jsonl")!), log.recent().length], [false, 1], "and gone with the next good read");
}
