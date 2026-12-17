/* RL-8: the settings fields that take typed text: what's saved and what's shown agree. */
import { parseAdjusts, parseCallout, parseCompanions, parseExportSubfolder, parseExtList, parseFolders, parseImportSubfolder, parsePause, parsePrefixes, parseTagList, parseTimes, readAdjusts, readCallout, readCompanions, readExtList, readFolders, readPause, readPrefixes, readSubfolder, readTagList, readTimes, readTimezone } from "../../src/typed-settings";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

__eq([parseAdjusts("5M, 1 h, soon, 5m"), readAdjusts("5M, 1 h, soon, 5m")], [["5m", "1h"], { text: "→ 5 minutes and 1 hour. Left out: “soon”", bad: true }], "adjustments");
__eq([parseAdjusts("60m, 1h, 7d, 1w"), readAdjusts("60m, 1h")], [["60m", "7d"], { text: "→ 1 hour" }], "the same length twice");
__eq(readExtList("pdf, ."), { text: "→ kept out: .pdf. Left out: “.”", bad: true }, "a lone dot");
__eq([parseFolders("/"), readFolders("/", ["Team"], "every folder")], [[], { text: "→ every folder" }], "a lone slash");
__eq(readAdjusts(""), { text: "→ no buttons" }, "no adjustments");
__eq([parseTimes("9am, 17:30, 25:00"), readTimes("9am, 17:30, 25:00")], [["09:00", "17:30"], { text: "→ 9am and 5:30pm. Left out: “25:00”", bad: true }], "times");
__eq([parseTagList("#work, two words, #"), readTagList("#work, two words, #")], [["work", "two-words"], { text: "→ #work and #two-words. Left out: “#”", bad: true }], "tags");
__eq(readTagList(""), { text: "" }, "no tags, nothing said");
__eq([[...parseExtList(".PDF; mp4 zip")], readExtList(".PDF; mp4 zip")], [["pdf", "mp4", "zip"], { text: "→ kept out: .pdf, .mp4 and .zip" }], "file types");
__eq([parseCompanions("edtz, .MD, a/b"), readCompanions("edtz, .MD, a/b")],
  [{ exts: [".edtz"], rejected: [".MD", "a/b"] }, { text: "→ encrypted with a note: files with its name plus .edtz. Left out: “.MD”, “a/b”", bad: true }], "companions");
__eq([parsePrefixes("_, old b"), readPrefixes("_, old b"), readPrefixes(" ,")],
  [["_", "old b"], { text: "→ leaves out folders whose name starts with “_” or “old b”" }, { text: "→ no folder is left out" }], "prefixes");
__eq([parseFolders("Team/, Nope"), readFolders("Team/, Nope", ["Team"], "every folder"), readFolders("", ["Team"], "every folder")],
  [["Team", "Nope"], { text: "→ Team. Not a Stashpad folder: “Nope”", bad: true }, { text: "→ every folder" }], "folders");
const now = (z: string) => `time in ${z}`;
__eq([readTimezone("", now), readTimezone(" Europe/London ", now).text, readTimezone("Mars/Base", now).bad], [{ text: "→ your system's time zone" }, "→ now time in Europe/London", true], "time zone");
__eq([parseCallout("in fo!"), readCallout("in fo!", ["info"]), readCallout("mine", ["info"]).bad, parseCallout("")], ["info", { text: "→ info" }, true, "info"], "callout");
__eq(["", "abc", "-5", "0", "1000", "99999"].map(parsePause), [300, 300, 300, 0, 1000, 10000], "pause saved");
__eq(["", "0", "1000", "99999"].map((v) => readPause(v).text), ["→ 0.3 seconds", "→ no pause", "→ 1 second", "→ 10 seconds, the longest there is"], "pause shown");
__eq(["abc", "-5"].map((v) => readPause(v)), [{ text: "Not a number: “abc”. 0.3 seconds is used instead.", bad: true }, { text: "Not a number: “-5”. 0.3 seconds is used instead.", bad: true }], "a pause that isn't one");

// ---- 0.693.4 (T3178): the import and export subfolder
const imp = (v: string, exp = "_exports") => parseImportSubfolder(v, exp), exp = (v: string, i = "_imports") => parseExportSubfolder(v, i);
__eq([imp(""), imp(" /_imports/ "), imp("In box"), exp("out / html"), exp("_exports"), exp("", "")], [{ path: "" }, { path: "_imports" }, { path: "In box" }, { path: "out/html" }, { path: "_exports" }, { path: "" }], "usable");
const refused: [string, { problem?: string }][] = [
  ["import ..", imp("..")], ["import nested", imp("a/b")], ["import the export folder", imp("Out", "out/html")], ["import Stashpad's own", imp("_Attachments")], ["import the default export folder", imp("_exports", "Out")],
  ["import hidden", imp(".in")], ["import a colon", imp("a:b")], ["export ..", exp("../x")], ["export a backslash", exp("a\\b")], ["export the import folder", exp("Inbox", "inbox")], ["export below it", exp("Inbox/x", "Inbox")], ["export the archive", exp("archive")],
];
for (const [what, r] of refused) __eq(!!r.problem, true, `refused: ${what}`);
__eq([readSubfolder(imp(".."), "none"), readSubfolder(imp(""), "none"), readSubfolder(imp("In"), "none")],
  [{ text: "Not used: a folder can't be called “..”.", bad: true }, { text: "→ none" }, { text: "→ “In” in each Stashpad folder" }], "what the line says");
