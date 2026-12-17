/** 0.685.2 (RL-9): a deleted folder's settings, kept encrypted with its own key. */
import { UNUSED_BY_SECURE, joinKept, moveTo, openKept, putBack, sealKept, takeWords, type WordySettings, isAbout, keptWaitingWords } from "../../src/kept-settings";
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const s: WordySettings = {
  colorAliases: { "A/P": { "#ff0000": "Divorce" }, "A/Px": { "#ff0000": "Other" }, Open: { "#00ff00": "Go" } },
  noteTemplates: { "A/P": "A/P/My template.md", "A/P/sub": "T/shared.md", Open: "T/shared.md" },
  draftAppendTargets: { "A/P": { id: "1", label: "Private title", path: "A/P/Private title.md", folder: "A/P", mode: "append" }, Open: { id: "2", path: "Open/x.md", folder: "Open", mode: "append" } },
  savedViews: [{ name: "Lawyer list", state: { folderOverride: "A/P", mode: "list" } }, { name: "Mine", state: { folderOverride: "Open" } }, { name: "Any", state: {} }],
  reEncryptWatch: [{ folder: "A/P", rootId: "r1", title: "Secret" } as never, { folder: "Open", rootId: "r2", title: "ok" } as never],
};
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const sorted = (v: unknown): unknown => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1).map(([k, x]) => [k, sorted(x)])) : v;
const was = copy(s), k1 = new Uint8Array(32).fill(1);

const t = takeWords(s, "A/P")!, after = { ...s, ...t.rest };
eq(s, was, "the settings passed in aren't changed");
assert(!/Divorce|My template|Private title|Lawyer|Secret|A\/P"/.test(JSON.stringify(after)), "nothing of the folder is left");
eq([after.colorAliases["A/Px"], after.savedViews.map((v) => v.name)], [{ "#ff0000": "Other" }, ["Mine", "Any"]], "other folders keep theirs, one with a longer name too");
eq(takeWords(after, "A/P"), null, "nothing to keep: null");
const sealed = await sealKept(t.kept, "k1", k1);
// Not "A/P" in `sealed` itself: "/" is a base64 letter, so random text holds it about once in 300 runs.
assert(!/Divorce/.test(sealed) && !/Divorce|A\/P/.test(atob(sealed)), "neither the words nor the path can be read");
eq(await openKept(sealed, "k1", k1), t.kept, "it opens with the key");
eq([await openKept(sealed, "k1", new Uint8Array(32)), await openKept(sealed, "k2", k1), await openKept("%%", "k1", k1)], [null, null, null], "not with another key, under another key's id, or damaged");
// Put back.
const back = { ...after, ...putBack(after, t.kept, "A/P").set };
eq(sorted({ ...back, savedViews: back.savedViews.length }), sorted({ ...was, savedViews: 3 , reEncryptWatch: [was.reEncryptWatch[1], was.reEncryptWatch[0]] }), "everything is back");
const moved = putBack(after, t.kept, "B/Q");
eq([moved.set.noteTemplates?.["B/Q"], moved.set.noteTemplates?.["B/Q/sub"], moved.set.draftAppendTargets?.["B/Q"].path, moved.set.savedViews?.at(-1)?.state.folderOverride, moved.left], ["B/Q/My template.md", "T/shared.md", "B/Q/Private title.md", "B/Q", null], "a folder back under another name: its paths follow");
const newer = { ...after, colorAliases: { ...after.colorAliases, "A/P": { "#ff0000": "New" } }, savedViews: [{ name: "Lawyer list", state: { folderOverride: "Open" } }] };
const r = putBack(newer, t.kept, "A/P").set;
eq([r.colorAliases?.["A/P"], r.savedViews?.length], [{ "#ff0000": "New" }, 1], "what was set since stays");
// Secure folders: colour names stay kept, the rest comes back.
const sec = putBack(after, t.kept, "A/P", UNUSED_BY_SECURE);
eq([sec.set.colorAliases, sec.left?.colorAliases, Object.keys(sec.left ?? {}).length], [undefined, t.kept.colorAliases, 2], "a secure folder's colour names stay encrypted");
eq(Object.keys(takeWords(s, "A/P", UNUSED_BY_SECURE)!.rest), ["colorAliases"], "and only they are taken while it's there");
const two = joinKept({ folder: "Z", colorAliases: { Z: { a: "new" } } }, t.kept);
eq([two.colorAliases, two.noteTemplates?.Z], [{ Z: { a: "new" } }, "Z/My template.md"], "kept twice: the newer wins, the rest is still there");
eq(moveTo(t.kept, "A/P") === t.kept, true, "same place: as it was");
// 0.685.3: a duplicate that was there when the original was deleted isn't the original.
const dup = { ...t.kept, copies: ["Copy"] };
eq([isAbout(dup, "A/P", false), isAbout(dup, "Copy", false), isAbout(dup, "Back", false), isAbout(dup, "Back", true)], [true, false, true, false], "the original and one that came back get them, a duplicate doesn't");
eq([joinKept({ folder: "Z" }, dup).copies, moveTo(dup, "Z").copies], [["Copy"], ["Copy"]], "and that's remembered");
// 0.685.6: what "Remove encryption" says before the key goes.
__eq(keptWaitingWords([]), "", "nothing waiting: nothing said");
__assert(/“F” \(deleted\).*restore and unlock that folder/.test(keptWaitingWords([{ folder: ".trash/F", gone: true }])), "a deleted folder: restore it first");
__assert(/cancel, unlock that folder/.test(keptWaitingWords([{ folder: "a/F", gone: false }])), "one that's here: unlock it");
__assert(/a deleted folder that had the same key as “D”.*restore and unlock/.test(keptWaitingWords([{ folder: "D", gone: false, copy: true }])), "only a duplicate is here");
