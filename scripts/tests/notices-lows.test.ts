/* Team notices, the saved notification history and live refresh (0.667.1, review lows). */
import { NotificationService } from "../../src/notifications";
import { TeamSeen } from "../../src/team-seen";
import { EngineState, runCheck } from "../../src/live-refresh-engine";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const rec = (id: number, message: string, folder = ""): any => ({ id, ts: id, message, kind: "info", category: "system", affectedIds: [], affectedPaths: [], affectedAuthorIds: [], folder, actionLabels: [] });
const shown = (s: any, message: string, folder = ""): void => { s.setMuted("system", true); s.show({ message, folder }); };

const run = async () => {
  {
    const t = new TeamSeen<object>(), old = {}, unread = {}, news = {};
    t.baseline(old, "aaa"); t.baseline(unread, undefined);
    __eq([t.knows(old, "aaa"), t.knows(unread, "bbb"), t.knows(news, "ccc")], [true, true, false], "a file whose text wasn't read yet at the start is old");
    __eq([t.knows(old, "ddd"), t.knows({}, "ddd")], [true, true], "an old note given a fresh id is still old, under both");
    t.add(news, "ccc"); __eq([t.knows({}, "ccc"), t.knows({}, "eee")], [true, false], "decided on once is enough");
    t.baselineIds(["fff"]); __eq([t.knows({}, "fff"), t.knows({}, "ggg")], [true, false], "a note in a locked file is old once it's unlocked"); // 0.707.2
  }
  {
    const s: any = new NotificationService({} as any);
    shown(s, "early"); s.loadHistory([rec(1, "a"), rec(7, "b")]); shown(s, "late");
    __eq(s.recent().map((r: any) => [r.id, r.message]), [[9, "late"], [8, "early"], [7, "b"], [1, "a"]], "shown while the history was read: kept, on top of it");
    const c: any = new NotificationService({} as any); c.clearHistory(); shown(c, "x"); c.loadHistory([rec(1, "a")]);
    __eq(c.recent().map((r: any) => r.message), ["x"], "cleared before it was read: stays cleared");
    const f: any = new NotificationService({} as any); f.forgetFolder("Priv"); f.loadHistory([rec(1, "a", "Priv/sub"), rec(2, "b", "Other")]);
    __eq(f.recent().map((r: any) => r.message), ["b"], "a folder forgotten before it was read: forgotten");
  }
  {
    let ok = false, now = 0, tries = 0; const known = new Map<string, any>([["", { kind: "folder" }]]), names = ["a.md"];
    const io: any = { list: async () => names.map((name) => ({ name, kind: "file" })), stat: async () => ({ mtime: 1, size: 1 }) };
    const vault: any = { known: (p: string) => known.get(p) ?? null, childrenOf: () => [...known.keys()].filter(Boolean), realPathOf: (p: string) => p, reread: async (p: string) => { tries++; if (ok) known.set(p, { kind: "file", mtime: 1, size: 1 }); } };
    const state = new EngineState(), check = () => runCheck(io, vault, state, [{ folder: "", real: "", deep: true }], { checkEdits: () => false, folderBudget: 9, statBudget: 9, now: () => now });
    for (let i = 0; i < 5; i++) { now += 1000; await check(); }
    __eq(tries, 3, "three failed loads, then left alone");
    now += 11 * 60_000; await check(); now += 1000; await check();
    __eq(tries, 4, "asked once more ten minutes on");
    ok = true; now += 11 * 60_000; await check();
    __eq([tries, known.has("a.md"), state.unresolvable.size, state.addAttempts.size], [5, true, 0, 0], "and it's there");
    ok = false; known.delete("a.md"); for (let i = 0; i < 4; i++) { now += 1000; await check(); }
    names.length = 0; now += 1000; await check(); names.push("a.md"); ok = true; now += 1000; await check();
    __eq(known.has("a.md"), true, "deleted and made again: tried at once");
  }
};
await run();
export {};
