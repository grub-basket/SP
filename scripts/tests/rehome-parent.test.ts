// 0.659.0 (review lows L12, L51): a note moved into another Stashpad folder is
// put at Home only when its parent really isn't there: not while the rest of
// the branch is still arriving, not when the parent sits in a plain subfolder,
// and never over a parent written meanwhile. 0.711.1: nor when the parent is in the
// Stashpad whose list shows the note (the note itself is in a plain subfolder), or
// can be in a locked file there.
(globalThis as any).window ??= globalThis;
import StashpadPlugin from "../../src/main";
import { LockedFiles } from "../../src/locked-files";
import { liveVault, note } from "./live-vault";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

// A clock the test moves by hand, so the waits are exact.
const realTimeout = globalThis.setTimeout, realNow = Date.now;
let now = 1_000_000, timers: { at: number; fn: () => void }[] = [];
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const advance = async (ms: number): Promise<void> => {
  const end = now + ms;
  for (;;) {
    const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    timers.splice(timers.indexOf(next), 1); now = next.at; next.fn(); await settle();
  }
  now = end;
};
(globalThis as any).window.setTimeout = (fn: () => void, ms: number) => { timers.push({ at: now + ms, fn }); return timers.length; };
Date.now = () => now;

try {
  const setup = () => {
    const v = liveVault();
    const pl: any = Object.create(StashpadPlugin.prototype);
    pl.app = v.app; pl.reHomePending = new Set(); pl.reHomeLastMove = new Map();
    pl.plainStashpadFolders = pl.discoverStashpadFolders = () => ["A", "B", "B/Ideas"];
    pl.foreignClaimedFolders = () => new Set(); pl.settings = { lockedSubtrees: [] };
    const files = new LockedFiles(v.app); pl.historySweep = { lockedFiles: files };
    pl.newLog = () => ({ append: async () => { /* nothing */ } });
    const move = (from: string, to: string): void => { const f = v.move(from, to); pl.maybeReHomeOnCrossFolderMove(f, from); };
    v.put("A/p-ppp.md", note({ id: "ppp", parent: "__root__" }));
    v.put("A/c-ccc.md", note({ id: "ccc", parent: "ppp" }));
    v.put("B/x-xxx.md", note({ id: "xxx", parent: "__root__" }));
    // A locked file with its sidecar (null: without one).
    const lock = (blob: string, meta: Record<string, unknown> | string | null): void => {
      v.put(blob, "locked"); if (meta) v.put(blob.replace(/stashenc$/, "stashmeta"), typeof meta === "string" ? meta : JSON.stringify(meta));
    };
    return { v, move, lock, pl };
  };
  {
    const { v, move } = setup();
    move("A/c-ccc.md", "B/c-ccc.md"); await advance(2500);
    __eq(v.fm("B/c-ccc.md").parent, "ppp", "child first: still waiting for its parent");
    move("A/p-ppp.md", "B/p-ppp.md"); await advance(20000);
    __eq(v.fm("B/c-ccc.md").parent, "ppp", "the parent arrived 2.5 s later: the child keeps it");
  }
  {
    const { v, move } = setup();
    move("A/c-ccc.md", "B/c-ccc.md"); await advance(20000);
    __eq(v.fm("B/c-ccc.md").parent, "__root__", "only the child moved: it goes to Home");
  }
  {
    const { v, move } = setup();
    v.put("B/Projects/p-ppp.md", note({ id: "ppp", parent: "__root__" }));
    move("A/c-ccc.md", "B/c-ccc.md"); await advance(20000);
    __eq(v.fm("B/c-ccc.md").parent, "ppp", "a parent in a plain subfolder counts");
  }
  {
    const { v, move } = setup();
    v.put("B/archive/p-ppp.md", note({ id: "ppp", parent: "__root__" }));
    move("A/c-ccc.md", "B/c-ccc.md"); await advance(20000);
    __eq(v.fm("B/c-ccc.md").parent, "__root__", "one in archive/ doesn't");
  }
  {
    const { v, move, pl } = setup(), files = pl.historySweep.lockedFiles, asked = files.mayHold.bind(files);
    files.mayHold = async (...q: any[]) => { if (v.app.vault.getAbstractFileByPath("B/c-ccc.md")) move("B/c-ccc.md", "A/c-ccc.md"); return asked(...q); };
    move("A/c-ccc.md", "B/c-ccc.md"); await advance(20000);
    __eq(v.fm("A/c-ccc.md").parent, "ppp", "moved back while it was looked for (0.711.2): it keeps the parent that is there");
  }
  {
    const { v, move } = setup();
    v.beforeFm = (f) => { if (f.path === "B/c-ccc.md") v.put(f.path, note({ id: "ccc", parent: "xxx" })); };
    move("A/c-ccc.md", "B/c-ccc.md"); await advance(20000);
    __eq(v.fm("B/c-ccc.md").parent, "xxx", "a parent written just before the write stays");
  }
  {
    const { v, move } = setup();
    move("A/c-ccc.md", "B/c-ccc.md"); await advance(1000);
    v.move("B/c-ccc.md", "A/c-ccc.md"); await advance(20000);
    __eq(v.fm("A/c-ccc.md").parent, "ppp", "moved back while waiting: left alone");
  }
  // ---- 0.711.1 ----
  // Only the child comes to `to`, with `make` having set up B: the parent it has then.
  const arrives = async (make: (x: ReturnType<typeof setup>) => void, to = "B/c-ccc.md"): Promise<unknown> => {
    const x = setup(); x.v.put("B/Home.md", note({ id: "__root__" })); make(x);
    x.move("A/c-ccc.md", to); await advance(20000);
    return x.v.fm(to).parent;
  };
  const P = { rootId: "ppp", ids: ["ppp"], count: 1 }, other = { rootId: "ooo", ids: ["ooo"], count: 1 };
  __eq(await arrives(({ lock }) => lock("B/P.stashenc", P)), "ppp", "its parent is only locked: it keeps it");
  __eq(await arrives(({ lock }) => lock("B/O.stashenc", { rootId: "ooo", ids: ["ooo", "ppp"], count: 2 })), "ppp", "locked with the note above it");
  __eq(await arrives(({ lock }) => lock("B/P.stashenc", P), "B/Ideas/c-ccc.md"), "ppp", "locked in the Stashpad, the note in its subfolder");
  __eq(await arrives(({ lock }) => lock("B/Ideas/P.stashenc", P)), "ppp", "and the other way round");
  __eq(await arrives(({ lock }) => lock("B/P.stashenc", { rootId: 42, count: 1 })), "__root__", "an older locked file of one other note");
  __eq(await arrives(({ lock }) => lock("B/O.stashenc", { rootId: "ooo", count: 3 })), "ppp", "an older one that doesn't name all it holds: it may be in there");
  __eq(await arrives(({ lock }) => lock("B/O.stashenc", "{ broken")), "ppp", "a sidecar that can't be read");
  __eq(await arrives(({ lock }) => lock("B/O.stashenc", null)), "ppp", "no sidecar (not synced yet)");
  __eq(await arrives(({ pl, v }) => { pl.settings.lockedSubtrees = [{ blob: "B/new.stashenc" }]; const was = v.app.vault.adapter.exists; v.app.vault.adapter.exists = async (p: string) => p === "B/new.stashenc" || was(p); }), "ppp", "locked a moment ago: on this device's list, not in the vault's yet");
  __eq(await arrives(({ pl }) => { pl.settings.lockedSubtrees = [{ blob: "B/gone.stashenc" }]; }), "__root__", "one on the list that is gone holds nothing");
  __eq(await arrives(({ lock }) => lock("B/O.stashenc", other)), "__root__", "another note is locked there: it goes to Home");
  __eq(await arrives(({ lock }) => lock("A/P.stashenc", P)), "__root__", "its parent is locked in the folder it came from");
  __eq(await arrives(({ lock }) => { lock("B/archive/P.stashenc", P); lock("B/trash/P.stashenc", { ...P, kind: "deleted" }); }), "__root__", "or in the archive or the trash");
  __eq(await arrives(({ v }) => v.put("B/p-ppp.md", note({ id: "ppp" })), "B/Ideas/c-ccc.md"), "ppp", "moved to a subfolder, the parent right in the Stashpad");
  __eq(await arrives(() => { /* nothing */ }, "B/Ideas/c-ccc.md"), "__root__", "moved to a subfolder, the parent nowhere");
  __eq(await arrives(({ v }) => { v.put("B/p-ppp.md", note({ id: "ppp" })); v.put("B/Ideas/Home.md", note({ id: "__root__" })); }, "B/Ideas/c-ccc.md"), "__root__", "that subfolder is a Stashpad of its own");
  __eq(await arrives(({ v }) => { v.put("B/p-ppp.md", note({ id: "ppp" })); v.staleCache.set("B/p-ppp.md", undefined); }), "ppp", "a note just unlocked, not read yet");
  __eq(await arrives(({ v, pl }) => { const all = pl.historySweep.lockedFiles; pl.historySweep.lockedFiles = { mayHold: async (...x: [string, string]) => { const r = await all.mayHold(...x); v.put("B/p-ppp.md", note({ id: "ppp" })); return r; } }; }), "ppp", "unlocked while the locked files were read");
  // 0.711.2: one Obsidian hasn't read doesn't stop it from being looked at.
  __eq(await arrives(({ v }) => v.staleCache.set("B/x-xxx.md", undefined)), "__root__", "another note there isn't read yet: it's read from the disk");
  __eq(await arrives(({ v }) => v.staleCache.set("B/c-ccc.md", undefined)), "__root__", "nor is the note itself");
  __eq(await arrives(({ v }) => { v.staleCache.set("B/x-xxx.md", undefined); const was = v.app.vault.read; v.app.vault.read = async (f: any) => { if (f.path === "B/x-xxx.md") throw new Error("EIO"); return was(f); }; }), "ppp", "one that can't be read at all may be its parent");
} finally { (globalThis as any).window.setTimeout = realTimeout; Date.now = realNow; }
