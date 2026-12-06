/* Pure tests for src/secure-leftovers.ts (0.632.0: plain files older versions
 * left inside secure folders, found by shape only). */
import {
  dropNestedPaths, isAuthorStubText, isOkfIndexText, leftoverFolderNames, leftoverItemCount, leftoverPaths, secureLeftoverSummary,
  type SecureLeftovers,
} from "../../src/secure-leftovers";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

// ---- the import / export folder names ----
{
  const own = ["_trash", "_attachments", "_authors"];
  __eq(leftoverFolderNames(["", "_exports"], own), ["_imports", "_exports"], "defaults, a setting equal to one kept once");
  __eq(leftoverFolderNames(["/Inbox/", "Out/Sub"], own), ["_imports", "_exports", "Inbox", "Out/Sub"], "settings added, slashes trimmed, nested kept");
  __eq(leftoverFolderNames(["../x", "a/../b", "./c", "a//b"], own), ["_imports", "_exports"], "anything that could leave the folder: left out");
  __eq(leftoverFolderNames(["_TRASH", "_attachments/x", "_authors"], own), ["_imports", "_exports"], "the folder's own subfolders: never");
  __eq(leftoverFolderNames([5, null, "_IMPORTS"], own), ["_imports", "_exports"], "non-text skipped, case-duplicates kept once");
}

// ---- the OKF index (shape of okf.ts buildOkfIndex) ----
{
  const real = [
    "---", "type: index", "title: Vault (OKF index)", "---", "", "# Vault", "",
    "> Field legend: `okfType`→`type`, `okfTitle`→`title` …", "", "## Concepts", "_No concepts yet._", "",
  ].join("\n");
  __assert(isOkfIndexText(real), "Stashpad's OKF index");
  __assert(isOkfIndexText(real.replace(/\n/g, "\r\n")), "with Windows line ends");
  __assert(!isOkfIndexText(real.replace("type: index", "type: concept")), "another type: not it");
  __assert(!isOkfIndexText(real.replace("(OKF index)", "index")), "another title: not it");
  __assert(!isOkfIndexText(real.replace("> Field legend", "> Legend")), "no legend: not it");
  __assert(!isOkfIndexText("# index\nmy own notes"), "a note of the person's own called index.md: not it");
  __assert(!isOkfIndexText(undefined as unknown as string), "not text");
}

// ---- author pages (shape of main.ts buildAuthorStub) ----
{
  const page = ["---", "authorId: ab12cd", "aliases:", "  - \"Sam\"", "role: \"Editor\"", "department: \"Ops\"", "bot: true", "created: 2026-11-20T10:00:00.000Z", "---", "# Sam"].join("\n");
  const SELF = { id: "ab12cd", role: "Editor", department: "Ops" };
  __assert(isAuthorStubText(page, SELF), "Stashpad's author page");
  __assert(isAuthorStubText(["---", "authorId: ab12cd", "aliases:", "  - \"Sam\"", "created: 2026-11-20T10:00:00.000Z", "---", "# Sam"].join("\n")), "without role / department");
  __assert(!isAuthorStubText(page.replace("created:", "status: draft\ncreated:"), SELF), "a key of the person's own: not it");
  __assert(!isAuthorStubText(page.replace("---\nauthorId", "---\nid"), SELF), "no authorId first: not it");
  __assert(!isAuthorStubText("# Sam\nnotes about Sam"), "no frontmatter: not it");
  // Blind review: a page the person wrote in is theirs.
  __assert(!isAuthorStubText(page + "\n\nMet Sam at the offsite; follow up on the budget.", SELF), "text under the heading: not it");
  __assert(!isAuthorStubText(page.replace("# Sam", "Some notes"), SELF), "no heading, other text: not it");
  __assert(isAuthorStubText(page + "\n\n", SELF), "trailing blank lines still the stub");
  // 0.637.0 (blind review round 10): a coworker's page with the role and
  // department from their settings, as this device's registry knows them.
  const OTHER = { id: "zz99yy", role: "Me", department: "Mine" };
  const known = (id: string) => (id === "ab12cd" ? { role: "Editor", department: "Ops" } : null);
  __assert(!isAuthorStubText(page, OTHER), "control: a coworker's role / department, nothing known: not it");
  __assert(isAuthorStubText(page, OTHER, undefined, known), "a coworker's role / department as the registry knows them: the stub");
  __assert(!isAuthorStubText(page.replace("\"Editor\"", "\"Chief\""), OTHER, undefined, known), "a coworker's role that isn't the known one: not it");
  __assert(!isAuthorStubText(page, OTHER, undefined, () => ({ role: "Editor" })), "a department nobody knows: not it");
  // Blind review round 2: any line of the person's own makes it theirs.
  const own = (line: string): string => page.replace("created:", `${line}\ncreated:`);
  for (const [line, what] of [
    ["phone number: 555-1234", "a property with a space"], ["Größe: 170", "a non-ASCII property"],
    ["\"notes\": private", "a quoted key"], ["  - \"Sam Two\"", "a second alias"],
    ["# a YAML comment", "a comment"], ["role: |", "a block value"], ["tags: [a, b]", "a list value"],
  ] as const) __assert(!isAuthorStubText(own(line), SELF), `${what}: not a stub`);
  __assert(!isAuthorStubText(page.replace("role: \"Editor\"", "role: |\n  long text"), SELF), "a block-scalar continuation: not a stub");
  __assert(!isAuthorStubText(page.replace("# Sam", "# Sam — owes me 50"), SELF), "heading text other than the name: not a stub");
  __assert(!isAuthorStubText(page.replace("bot: true", "bot: false"), SELF), "bot other than true: not a stub");
  __assert(!isAuthorStubText(page.replace("created: 2026-11-20T10:00:00.000Z\n", ""), SELF), "no created: not a stub");
  // Blind review round 3: the values count. created must be Stashpad's
  // timestamp; role / department only as the person's own settings put them
  // on their own page.
  const self = { id: "ab12cd", role: "Editor", department: "Ops" };
  __assert(isAuthorStubText(page, self), "own page, role and department equal to the settings");
  __assert(!isAuthorStubText(page), "role / department with no settings to compare: not a stub");
  __assert(!isAuthorStubText(page, { ...self, id: "zz99zz" }), "someone else's page with a role: not a stub");
  __assert(!isAuthorStubText(page.replace("role: \"Editor\"", "role: Editor. Home phone 555-1234"), self), "text typed into role: not a stub");
  __assert(!isAuthorStubText(page.replace("department: \"Ops\"", "department: 'my notes about Sam'"), self), "text typed into department: not a stub");
  __assert(!isAuthorStubText(page.replace("role: \"Editor\"", "role: \"Editor\\nLine two\""), self), "an escape Stashpad never writes: not a stub");
  __assert(!isAuthorStubText(page.replace("created: 2026-11-20T10:00:00.000Z", "created: met at the offsite, call Tue"), self), "text in created: not a stub");
  __assert(isAuthorStubText(page.replace("created: 2026-11-20T10:00:00.000Z", "created: \"2026-11-20T10:00:00Z\""), self), "a quoted timestamp still is");
  // Blind review round 4: the alias must be a name known for that author.
  const names = (id: string): string[] => (id === "ab12cd" ? ["Sam", "Samuel"] : []);
  __assert(isAuthorStubText(page, SELF, names), "the alias is a known name");
  __assert(isAuthorStubText(page.replace(/Sam/g, "Samuel"), SELF, names), "or a name they had before");
  __assert(!isAuthorStubText(page.replace(/"Sam"/, "\"Sam owes me 50\"").replace("# Sam", "# Sam owes me 50"), SELF, names), "alias and heading both edited to text of the person's own: not a stub");
  __assert(!isAuthorStubText(page, SELF, () => []), "an author nobody here knows: not a stub");
  // Rewritten by refreshAuthorStub (Obsidian's YAML writer: plain values).
  const rewritten = ["---", "authorId: ab12cd", "aliases:", "  - Sam", "role: Editor", "created: 2026-11-20T10:00:00.000Z", "---", "# Sam", ""].join("\n");
  __assert(isAuthorStubText(rewritten, SELF), "the page after a rename rewrite");
  __assert(isAuthorStubText(rewritten.replace(/\n/g, "\r\n"), SELF), "with Windows line ends");
  __assert(isAuthorStubText(["---", "authorId: ab12cd", "aliases:", "  - 'Sam ''S'''", "created: 2026-11-20T10:00:00.000Z", "---", "# Sam 'S'"].join("\n")), "single-quoted alias");
  __assert(isAuthorStubText(["---", "authorId: ab12cd", "aliases:", "  - \"A \\\"Q\\\" B\"", "created: 2026-11-20T10:00:00.000Z", "---", "# A \"Q\" B"].join("\n")), "escaped quotes in the alias");
}

// ---- nested folders ----
{
  __eq(dropNestedPaths(["S/_exports", "S/_exports/stash", "S/_imports"]), ["S/_exports", "S/_imports"], "a folder inside another listed one goes with it");
  __eq(dropNestedPaths(["S/_Exports/stash", "S/_exports"]), ["S/_exports"], "matched without case, any order");
  __eq(dropNestedPaths(["S/_ex", "S/_exports"]), ["S/_ex", "S/_exports"], "a shared prefix isn't nesting");
}

// ---- counting, paths, words ----
{
  const L = (o: Partial<SecureLeftovers>): SecureLeftovers => ({ folder: "S", emptyFolders: [], okfIndex: null, authorPages: [], authorsDir: null, ...o });
  const whole = L({ emptyFolders: ["S/_imports", "S/_exports"], okfIndex: "S/index.md", authorPages: ["S/_authors/a.md", "S/_authors/b.md"], authorsDir: "S/_authors" });
  __eq(leftoverItemCount(whole), 4, "a whole _authors counts once");
  __eq(leftoverPaths(whole), ["S/_imports", "S/_exports", "S/index.md", "S/_authors"], "the folder goes, not its pages one by one");
  const some = L({ authorPages: ["S/_authors/a.md"] });
  __eq([leftoverItemCount(some), leftoverPaths(some)], [1, ["S/_authors/a.md"]], "_authors with other files: only the pages");
  __eq(leftoverItemCount(L({})), 0, "nothing");
  __eq(secureLeftoverSummary([whole]), "2 empty folders, an OKF index note and 2 author pages", "words, counts only");
  __eq(secureLeftoverSummary([L({ okfIndex: "S/index.md" })]), "an OKF index note", "one kind");
  __eq(secureLeftoverSummary([L({ emptyFolders: ["S/_imports"] }), L({ folder: "T", authorPages: ["T/_authors/x.md"] })]), "an empty folder and an author page", "over folders");
  __eq(secureLeftoverSummary([]), "", "nothing to say");
  __assert(!/\bS\b|_imports|index\.md|_authors/.test(secureLeftoverSummary([whole])), "no folder or file names in the words");
}
