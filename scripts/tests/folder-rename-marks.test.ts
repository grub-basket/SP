// 0.669.1 (review lows): what follows a renamed folder: secure markers (while
// the key file is still being read, and in another case), and busy holds.
import { EncPrefsMoves } from "../../src/enc-prefs-moves";
import { movedMarkerPath } from "../../src/folder-remap";
import { FolderHolds } from "../../src/secure-busy";
import { remapRemembered } from "../../src/secure-home-mark";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const sec = (keyId: string) => ({ secure: { keyId } });
const none = () => false;
const ren = (from: string, to: string) => (p: string) => movedMarkerPath(p, from, to, none) ?? p;
const tick = () => new Promise((r) => setTimeout(r, 0));

async function run(): Promise<void> {
  // "Diary" (old, deleted) leaves an entry; secure "Journal" is renamed to it.
  for (const order of ["old first", "old last"]) {
    const m = new EncPrefsMoves<any>();
    let prefs: Record<string, any> = order === "old first" ? { Diary: sec("old"), Journal: sec("new") } : { Journal: sec("new"), Diary: sec("old") };
    const asked: string[] = []; const waiting: ((l: string[] | null) => void)[] = [];
    const settle = () => m.settle((p) => { asked.push(p); return new Promise((r) => waiting.push(r)); }, () => prefs, (n) => { prefs = n; });
    prefs = m.remap(prefs, ren("Journal", "Diary"));
    __eq(Object.keys(prefs), ["Diary"], `${order}: moved at once, before the disk answers`);
    const first = settle();
    // Renamed again while the key file is read: the candidates go along.
    prefs = m.remap(prefs, ren("Diary", "Log"));
    const second = settle();
    await tick(); waiting[0](["new"]); waiting[1](["new"]); await first; await second;
    __eq([asked, prefs], [["Diary", "Log"], { Log: sec("new") }], `${order}: the key in the folder decides, where it is now`);
  }
  {
    // Two renames meeting a second leftover: all three are weighed.
    const m = new EncPrefsMoves<any>();
    let prefs: Record<string, any> = { Log: sec("older"), Journal: sec("new"), Diary: sec("old") };
    prefs = m.remap(prefs, ren("Journal", "Diary"));
    prefs = m.remap(prefs, ren("Diary", "Log"));
    await m.settle(async () => ["new"], () => prefs, (n) => { prefs = n; });
    __eq(prefs, { Log: sec("new") }, "three entries on one path: the folder's own");
  }
  {
    // Changed by someone else while the disk was read: left alone. A read that throws: the marker stays.
    const m = new EncPrefsMoves<any>();
    let prefs: Record<string, any> = m.remap({ A: sec("1"), B: { x: 1 } }, ren("A", "B"));
    __eq(prefs, { B: sec("1") }, "without the key file, the secure marker is kept");
    await m.settle(async () => { prefs = { B: sec("9") }; return ["other"]; }, () => prefs, (n) => { prefs = n; });
    __eq(prefs, { B: sec("9") }, "an entry changed meanwhile stays");
    prefs = m.remap({ A: sec("1"), B: { x: 1 } }, ren("A", "B"));
    await m.settle(async () => { throw new Error("EIO"); }, () => prefs, (n) => { prefs = n; });
    __eq(prefs, { B: sec("1") }, "nor when it can't be read");
  }
  // A marker in another case than its folder.
  __eq(movedMarkerPath("SECURE/in", "Secure", "Vault", none), "Vault/in", "moves with it");
  __eq(movedMarkerPath("SECURE", "Secure", "Vault", (p) => p === "SECURE"), null, "not when a folder spelled like it exists");
  __eq(movedMarkerPath("Secure", "Secure", "Vault", () => true), "Vault", "the exact one always moves");
  __eq([movedMarkerPath("Secured", "Secure", "V", none), movedMarkerPath("Sec", "Secure", "V", none)], [null, null], "other names stay");
  __eq(remapRemembered({ SECURE: "k" } as any, "Secure", "Vault", none).marks, { Vault: "k" }, "a remembered Home mark too");
  __eq(remapRemembered({ secure: "k" } as any, "Secure", "secure", none).marks, { secure: "k" }, "renamed only in case: not lost");
  {
    const h = new FolderHolds();
    const release = h.hold("A/Sec"), other = h.hold("Ab");
    h.renamed("A", "B");
    __eq([h.has("B/Sec"), h.has("A/Sec"), h.has("Ab")], [true, false, true], "a busy folder stays busy under its new name");
    const again = h.hold("A/Sec");      // a new folder at the old name
    release(); release();
    __eq([h.has("B/Sec"), h.has("A/Sec")], [false, true], "released where it is now, never another's hold");
    again(); other();
    __eq([h.has("A/Sec"), h.has("Ab")], [false, false], "all released");
  }
}
await run();
export {};
