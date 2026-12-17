// Run via `node scripts/tests/run.mjs scripts/tests/sp-cli.test.ts`.
// 2026-12-06: the `sp` CLI (scripts/sp.mjs), read verbs only, against scratch
// vaults made under the OS temp folder. Covers the continuous-review fixes:
// argument parsing (M2), --folder kept inside the vault (M1), odd frontmatter
// and order files (L2), FIFOs and symlinks in the folder (L3), the cycle
// guard / id tie-break / nested Home (L5), the default vault (L6) and
// control-character stripping (L7). Every spawn runs with SP_SLOT set to a
// name that is no obs-dev slot, so even a mistaken live verb dies before any
// network call; and none is issued here.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const SP = resolve(process.cwd(), "scripts/sp.mjs");
assert(existsSync(SP), "run from the repo root (scripts/sp.mjs not found)");

type Run = { status: number | null; out: string; err: string; timedOut: boolean };
function sp(args: string[], env: Record<string, string> = {}): Run {
  const r = spawnSync(process.execPath, [SP, ...args], {
    encoding: "utf8", timeout: 15000,
    env: { ...process.env, SP_SLOT: "nope", ...env },
  });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "", timedOut: !!r.error };
}
const note = (id: string | null, extra: string, body: string): string =>
  `---\n${id === null ? "" : `id: ${id}\n`}${extra}---\n${body}\n`;

const ROOT = mkdtempSync(join(tmpdir(), "sp-cli-"));
const V = join(ROOT, "Vault");
const F = join(V, "F");
mkdirSync(join(F, "zz"), { recursive: true });
writeFileSync(join(F, "Home.md"), note("__root__", "created: 2026-01-01\n", "Home"));
writeFileSync(join(F, "zz", "Home.md"), note("__root__", "", "Nested home"));
writeFileSync(join(F, "a.md"), note("n1", "created: 2026-01-02\n", "First note"));
writeFileSync(join(F, "b.md"), note("n2", "parent: n1\ncreated: 2026-01-03\n", "Child of first\n\n-dash word here"));
writeFileSync(join(F, "c.md"), note("n3", "created: 2026-01-04\n", "- [ ] buy milk"));

// ---- argument parsing (M2) ----
{
  const r = sp(["ls", "/", `--vault=${V}`, "--folder=F"]);
  eq([r.status, r.timedOut], [0, false], "--vault=V --folder=F is understood");
  assert(r.out.includes("n1") && r.out.includes("First note"), "lists the folder's notes");
}
{
  const r = sp(["tree", "/", "--vault", V, "--folder", "F", "-d=1"]);
  assert(r.status === 0 && r.out.includes("n1") && !r.out.includes("n2"), "-d=1 stops at the top level");
  const r2 = sp(["tree", "/", "--vault", V, "--folder", "F", "--depth", "2"]);
  assert(r2.status === 0 && r2.out.includes("n2"), "--depth 2 shows the child");
}
{
  const r = sp(["find", "--vault", V, "--folder", "F", "--", "-dash"]);
  assert(r.status === 0 && r.out.includes("n2") && r.out.includes("1 match"), "-- ends the flags: “-dash” is searched for");
  const r2 = sp(["find", "- [ ] buy", "--vault", V, "--folder", "F"]);
  assert(r2.status === 0 && r2.out.includes("n3"), "a word starting “- ” is text, not a flag");
}
for (const [args, want, what] of [
  [["ls", "/", "--vault", V, "--folder", "F", "--bogus"], "unknown flag", "an unknown flag"],
  [["ls", "/", "--folder", "F", "--vault"], "--vault needs a value", "a trailing --vault"],
  [["ls", "/", "--vault", "--folder", "F"], "--vault needs a value", "--vault followed by another flag"],
  [["ls", "/", "--vault", V, "--folder="], "--folder needs a value", "an empty --folder="],
  [["info", "--vault", V, "--folder", "F", "--live=1"], "takes no value", "--live=1"],
  [["tree", "/", "--vault", V, "--folder", "F", "-d", "x"], "whole number", "-d x"],
] as Array<[string[], string, string]>) {
  const r = sp(args);
  assert(r.status === 1 && r.err.includes(want), `${what} is refused (got ${r.status}: ${r.err.trim()})`);
  eq(r.out, "", `${what}: nothing printed to stdout`);
}

// ---- --folder stays inside the vault (M1) ----
{
  const OUT = join(ROOT, "Outside");
  mkdirSync(join(OUT, "Daily"), { recursive: true });
  writeFileSync(join(OUT, "Daily", "x.md"), note("out1", "", "outside note"));
  symlinkSync(OUT, join(V, "Link"));
  for (const [folder, want] of [
    ["../Outside/Daily", ". or .."], ["F/../../Outside/Daily", ". or .."], ["./F", ". or .."],
    [join(OUT, "Daily"), "absolute"], ["file:F", "URL"], ["F\\x", "backslash"],
    ["Link/Daily", "outside the vault"], ["Missing", "folder not found"], ["F/a.md", "isn't a folder"],
  ] as Array<[string, string]>) {
    const r = sp(["ls", "/", "--vault", V, "--folder", folder]);
    assert(r.status === 1 && r.err.includes(want), `--folder ${folder} refused with “${want}” (got ${r.status}: ${r.err.trim()})`);
    assert(!r.out.includes("out1"), `--folder ${folder}: nothing outside the vault is listed`);
  }
  const r = sp(["ls", "/", "--vault", V, "--folder", "F//"]);
  assert(r.status === 0 && r.out.includes("n1"), "a trailing slash is normalised away");
}

// ---- nested Home, cycles, tie-break (L5) ----
{
  const r = sp(["path", "/", "--vault", V, "--folder", "F"]);
  assert(r.status === 0 && r.out.includes(join(F, "Home.md")) && !r.out.includes(join("zz", "Home.md")), "the folder's own Home is the root, not a nested one");

  const C = join(V, "Cyc");
  mkdirSync(C);
  // "0.md" is walked first: the note that only LEADS into the cycle.
  writeFileSync(join(C, "0.md"), note("lead", "parent: aaa\ncreated: 2026-01-05\n", "lead-in"));
  writeFileSync(join(C, "a.md"), note("aaa", "parent: bbb\ncreated: 2026-01-02\n", "cycle A"));
  writeFileSync(join(C, "b.md"), note("bbb", "parent: aaa\ncreated: 2026-01-03\n", "cycle B"));
  writeFileSync(join(C, "s.md"), note("self", "parent: self\ncreated: 2026-01-06\n", "self parent"));
  const ls = sp(["ls", "aaa", "--vault", V, "--folder", "Cyc"]);
  assert(ls.status === 0 && ls.out.includes("lead"), `a note leading into a cycle keeps its parent (tree-index 0.620.3): ${ls.out}`);
  const top = sp(["ls", "/", "--vault", V, "--folder", "Cyc"]);
  const topIds = top.out.split("\n").slice(1).map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
  eq(topIds.filter((id) => id === "aaa" || id === "bbb").length, 1, "exactly one cycle member is moved to the root");
  assert(!topIds.includes("lead"), "the lead-in note is not at the root");
  assert(topIds.includes("self"), "a self-parented note is at the root");

  const T = join(V, "Tie");
  mkdirSync(T);
  writeFileSync(join(T, "0.md"), note("zeta", "created: 2026-01-01T00:00:00\n", "zeta"));
  writeFileSync(join(T, "1.md"), note("alpha", "created: 2026-01-01T00:00:00\n", "alpha"));
  const tie = sp(["ls", "/", "--vault", V, "--folder", "Tie"]);
  assert(tie.status === 0 && tie.out.indexOf("alpha") < tie.out.indexOf("zeta"), "equal created: ordered by id");
}

// ---- odd frontmatter and order files (L2) ----
{
  const O = join(V, "Odd");
  mkdirSync(O);
  writeFileSync(join(O, "Home.md"), note("__root__", "", "Home"));
  writeFileSync(join(O, "blankid.md"), note(null, "id:\ncreated:\n", "blank id"));
  writeFileSync(join(O, "trueid.md"), note("true", "", "id true"));
  writeFileSync(join(O, "listid.md"), note("[x, y]", "", "id list"));
  writeFileSync(join(O, "d.md"), note("ddd", "created:\nparent:\n", "blank created"));
  writeFileSync(join(O, "e.md"), note("eee", "created: true\n", "created true"));
  writeFileSync(join(O, "f.md"), note("3", "created: 2026-01-09\n__proto__:\n  - polluted\n", "numeric id"));
  writeFileSync(join(O, "g.md"), note("ggg", "created: 2026-01-01\n", "plain"));
  for (const order of ["null", "\"text\"", "[1, 2]", "{not json", "{\"__root__\": null}"]) {
    writeFileSync(join(O, ".stashpad-order.json"), order);
    for (const verb of [["ls", "/"], ["tree", "/"], ["info"], ["find", "note"], ["cat", "ddd"]]) {
      const r = sp([...verb, "--vault", V, "--folder", "Odd"]);
      assert(r.status === 0 && !r.timedOut, `${verb[0]} with order file ${order} doesn't crash (got ${r.status}: ${r.err.trim().split("\n")[0]})`);
    }
  }
  const ls = sp(["ls", "/", "--vault", V, "--folder", "Odd"]);
  assert(!ls.out.includes("blank id") && !ls.out.includes("id list") && !ls.out.includes("id true"), "a blank, list or boolean id is no id (skipped, like readId)");
  assert(ls.out.includes("ddd") && ls.out.includes("eee") && ls.out.includes("3 "), "blank created / created true / numeric id all listed");
  const cat = sp(["cat", "ddd", "--vault", V, "--folder", "Odd"]);
  assert(cat.out.includes("parent: __root__"), "a blank parent is the root");
  // Numeric entries in the order file match text ids (src/order-store.ts readId).
  writeFileSync(join(O, ".stashpad-order.json"), JSON.stringify({ __root__: [3, null, "ggg"] }));
  const ord = sp(["ls", "/", "--vault", V, "--folder", "Odd"]);
  const ids = ord.out.split("\n").slice(1).map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
  eq(ids.slice(0, 2), ["3", "ggg"], "the order file's ids come first, a number matching its text id");
}

// ---- FIFOs and symlinks in the folder (L3) ----
{
  const P = join(V, "Pipes");
  mkdirSync(P);
  writeFileSync(join(P, "a.md"), note("ppp", "", "real note"));
  const fifo = spawnSync("mkfifo", [join(P, "fifo.md")]);
  const fifo2 = spawnSync("mkfifo", [join(P, ".stashpad-order.json")]);
  assert(fifo.status === 0 && fifo2.status === 0, "mkfifo made the test FIFOs");
  if (existsSync("/dev/zero")) symlinkSync("/dev/zero", join(P, "zero.md"));
  // A Home outside the vault carrying the secure mark, linked in: it must not
  // be read (so the folder must not be called secure).
  const OUT2 = join(ROOT, "Outside2");
  mkdirSync(OUT2);
  writeFileSync(join(OUT2, "home.md"), note("__root__", "stashpadSecure: k1\n", "Home"));
  symlinkSync(join(OUT2, "home.md"), join(P, "Home.md"));
  for (const verb of [["ls", "/"], ["info"], ["tree", "/"]]) {
    const r = sp([...verb, "--vault", V, "--folder", "Pipes"]);
    assert(!r.timedOut, `${verb[0]} doesn't hang on a FIFO or /dev/zero link`);
    assert(r.status === 0 && !r.out.includes("secure folder"), `${verb[0]}: a linked file outside the folder isn't read (got ${r.status}: ${r.out.trim()} ${r.err.trim()})`);
  }
  // The secure mark in a real Home file is still found (head read).
  const S = join(V, "Sec");
  mkdirSync(S);
  writeFileSync(join(S, "Home.md"), String.fromCharCode(0xFEFF) + note("__root__", "stashpadSecure: k1\r\n", "Home").replace(/\n/g, "\r\n"));
  const sec = sp(["ls", "/", "--vault", V, "--folder", "Sec"]);
  assert(sec.status === 0 && sec.out.includes("is a secure folder"), "a real secure Home (BOM + CRLF) is still detected");
}

// ---- control characters are stripped (L7) ----
{
  const K = join(V, "Ctl");
  mkdirSync(K);
  const nasty = "Title \u001b[2J\u001b]0;pwned\u0007 bell\r over \u007f del \u009b31m c1";
  writeFileSync(join(K, "ctl\u001b[1m.md"), note("kkk\u001b[0m", "color: \"\u001b[41m\"\n", `${nasty}\nline two\twith tab`));
  const bad = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;
  for (const verb of [["ls", "/"], ["tree", "/"], ["cat", "kkk"], ["find", "bell"], ["path", "kkk"]]) {
    const r = sp([...verb, "--vault", V, "--folder", "Ctl"]);
    assert(r.status === 0, `${verb[0]} on a note with control characters runs (got ${r.status}: ${r.err.trim()})`);
    assert(!bad.test(r.out), `${verb[0]}: no control characters reach the terminal: ${JSON.stringify(r.out)}`);
    assert(r.out.includes("Title"), `${verb[0]}: the readable text is still there`);
  }
  const cat = sp(["cat", "kkk", "--vault", V, "--folder", "Ctl"]);
  assert(cat.out.includes("line two\twith tab"), "tabs and newlines are kept");
  const miss = sp(["cat", "nomatch\u001b[2J", "--vault", V, "--folder", "Ctl"]);
  assert(miss.status === 1 && !bad.test(miss.err), "error messages are cleaned too");
}

// ---- default vault (L6): beside the shared _obs-dev driver, per slot ----
{
  const def = (slot: string): string => (sp([], { SP_SLOT: slot }).out.match(/^Default vault: (.*)$/m) ?? [])[1] ?? "";
  const a = def("a");
  assert(a.endsWith("/Claude Dev Vault") && !a.includes("/.claude/worktrees/"), `default vault for slot a: ${a}`);
  assert(def("b").endsWith("/Claude Dev Vault B"), "slot b defaults to Claude Dev Vault B");
  assert(def("ae").endsWith("/Claude Dev Vault AE"), "slot ae defaults to Claude Dev Vault AE");
  assert(def("nope").endsWith("/Claude Dev Vault"), "an unknown slot falls back to Claude Dev Vault (help text only)");
  // Fix review: a verb that would read the default vault refuses an unknown
  // slot (it used to read slot a's quietly); with --vault it reads as asked.
  const r = sp(["ls", "/", "--folder", "F"], { SP_SLOT: "ab1" });
  assert(r.status === 1 && /isn't an obs-dev slot/.test(r.err), "unknown slot, no --vault: refused");
  const ok = sp(["ls", "/", "--vault", V, "--folder", "F"], { SP_SLOT: "ab1" });
  eq(ok.status, 0, "unknown slot with --vault: reads that vault");
  // SP_SLOT unset: the chat's OBS_DEV_SLOT picks the default vault.
  const viaObs = (spawnSync(process.execPath, [SP], { encoding: "utf8", env: { ...process.env, SP_SLOT: "", OBS_DEV_SLOT: "ae" } }).stdout ?? "").match(/^Default vault: (.*)$/m)?.[1] ?? "";
  assert(viaObs.endsWith("/Claude Dev Vault AE"), `OBS_DEV_SLOT is the fallback for SP_SLOT (${viaObs})`);
}

// ---- fix review: a secure mark past 16 KB of Home frontmatter ----
{
  const S = join(V, "LongHome");
  mkdirSync(join(S, "_trash"), { recursive: true });
  const kids = Array.from({ length: 900 }, (_, i) => `  - "[[Note number ${i} with a longish title-abcd${i}]]"`).join("\n");
  writeFileSync(join(S, "Home.md"), `---\nid: __root__\nchildren:\n${kids}\nstashpadSecure: k123\n---\nHome\n`);
  writeFileSync(join(S, "_trash", "a.stashsec"), "x");
  const r = sp(["ls", "/", "--vault", V, "--folder", "LongHome"]);
  assert(r.status === 0 && /secure folder: 0 encrypted notes \(\+1 deleted\)/.test(r.out), `the mark after a long children list is found (${r.out.trim().slice(0, 120)})`);
}

// ---- review R2: argument counts, repeated or misplaced flags, unknown command ----
{
  const base = ["--vault", V, "--folder", "F"];
  for (const [args, want, what] of [
    [["path", "buy", "milk", ...base], "takes one target", "path with two words (a title with a space, unquoted)"],
    [["done", "n1", "n2", ...base], "takes one target", "done with two ids"],
    [["move", "n1", "n2", "n3", ...base], "a note and a destination", "move with three"],
    [["info", "x", ...base], "no arguments", "info with an argument"],
    [["ls", "/", ...base, "--folder", "F"], "given twice", "--folder twice"],
    [["tree", "/", ...base, "-d", "1", "--depth", "2"], "given twice", "-d and --depth"],
    [["ls", "/", ...base, "-d", "2"], "doesn't apply to ls", "-d on ls"],
    [["cat", "n1", ...base, "--live"], "doesn't apply to cat", "--live on cat"],
  ] as Array<[string[], string, string]>) {
    const r = sp(args);
    assert(r.status === 1 && r.err.includes(want), `${what} is refused (got ${r.status}: ${r.err.trim()})`);
    eq(r.out, "", `${what}: nothing printed to stdout`);
  }
  const unk = sp(["ad", "/", "x", ...base]);
  assert(unk.status === 2 && unk.err.includes("unknown command") && unk.out === "", `an unknown command exits 2 with the help on stderr (got ${unk.status})`);
  const help = sp(["--help"]);
  assert(help.status === 0 && help.out.includes("Commands:"), "--help prints the help and exits 0");
  const quoted = sp(["path", "First note", ...base]);
  assert(quoted.status === 0 && quoted.out.includes("[n1]"), "a quoted title with a space is one target");
  const add = sp(["add", "/", "two", "words", ...base]);
  assert(add.status === 1 && !/takes/.test(add.err), `add still takes several words of text (it stops later, at the slot: ${add.err.trim()})`);
}

// ---- review R2: frontmatter read the way YAML reads it ----
{
  const Y = join(V, "Yaml");
  mkdirSync(Y);
  writeFileSync(join(Y, "Home.md"), note("__root__", "", "Home"));
  writeFileSync(join(Y, "p.md"), note("ppp", "created: 2026-01-01\n", "Parent"));
  writeFileSync(join(Y, "c.md"), note("ccc", "parent: ppp # moved here\ncreated: 2026-01-02\n", "Commented parent"));
  writeFileSync(join(Y, "q.md"), note("qqq", "parent: \"ppp\" # quoted\ncreated: 2026-01-03\n", "Quoted commented parent"));
  writeFileSync(join(Y, "n.md"), "---\nid: nnn\ncreated: 2026-01-04\n---");
  writeFileSync(join(Y, "e.md"), note("93e6", "created: 2026-01-05\n", "Number-shaped id"));
  writeFileSync(join(Y, "x.md"), "---\nid: xxx\n----\ncreated: 2026-01-06\n---\nbody x\n");
  writeFileSync(join(Y, "h.md"), note("hhh", "created: 2026-01-07\ncolor: \"#ff0000\" # red\ntags: [\"a #b\", c]\n", "Hash inside quotes"));
  const run = (...a: string[]) => sp([...a, "--vault", V, "--folder", "Yaml"]);
  const kids = run("ls", "ppp");
  assert(kids.out.includes("ccc") && kids.out.includes("qqq"), `a parent with a trailing comment is that parent (${kids.out.trim()})`);
  const top = run("ls", "/");
  assert(top.out.includes("93000000") && !top.out.includes("93e6 "), "an id YAML reads as a number is keyed as the plugin keys it");
  assert(top.out.includes("body x"), "a `----` line doesn't close the frontmatter");
  const cat = run("cat", "nnn");
  eq((cat.out.split("\n---\n")[1] ?? "x").trim(), "", "a file ending at the closing line has an empty body");
  assert(!run("find", "created").out.includes("nnn"), "its frontmatter isn't searched as text");
  const h = run("cat", "hhh");
  assert(h.out.includes('color: "#ff0000"') && h.out.includes('tags: ["a #b","c"]'), `a # inside quotes is kept (${h.out.split("\n")[2]})`);
}

// ---- review R2: the saved sort mode and list pins ----
{
  const M = join(V, "Sort");
  mkdirSync(M);
  writeFileSync(join(M, "Home.md"), note("__root__", "", "Home"));
  writeFileSync(join(M, "a.md"), note("aaa", "created: 2026-01-01\n", "Banana"));
  writeFileSync(join(M, "b.md"), note("bbb", "created: 2026-01-02\n", "apple"));
  writeFileSync(join(M, "c.md"), note("ccc", "created: 2026-01-03\n", "Cherry"));
  const ids = (): string[] => sp(["ls", "/", "--vault", V, "--folder", "Sort"]).out.split("\n").slice(1).map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
  eq(ids(), ["aaa", "bbb", "ccc"], "no sort file: created order");
  writeFileSync(join(M, ".stashpad-order.json"), JSON.stringify({ __root__: ["ccc", "aaa", "bbb"] }));
  eq(ids(), ["ccc", "aaa", "bbb"], "manual order");
  writeFileSync(join(M, ".stashpad-sort.json"), JSON.stringify({ __root__: "title-az" }));
  eq(ids(), ["bbb", "aaa", "ccc"], "title A→Z (ignoring case) wins over the manual order");
  writeFileSync(join(M, ".stashpad-sort.json"), JSON.stringify({ __root__: "created-desc" }));
  eq(ids(), ["ccc", "bbb", "aaa"], "created, newest first");
  writeFileSync(join(M, ".stashpad-sort.json"), JSON.stringify({ __root__: "bogus" }));
  eq(ids(), ["ccc", "aaa", "bbb"], "an unknown mode is manual");
  writeFileSync(join(M, "d.md"), note("ddd", "created: 2026-01-04\nlistPinned: top\nlistPinnedAt: 2026-02-02T00:00:00Z\n", "Date"));
  writeFileSync(join(M, "e.md"), note("eee", "created: 2026-01-05\nlistPinned: bottom\n", "Elder"));
  writeFileSync(join(M, "f.md"), note("fff", "created: 2026-01-06\nlistPinned: true\nlistPinnedAt: 2026-02-01T00:00:00Z\n", "Fig"));
  eq(ids(), ["fff", "ddd", "ccc", "aaa", "bbb", "eee"], "pinned to the top lead (by pin time), pinned to the bottom trail");
}

// ---- review R2: a very deep chain doesn't overflow `tree` ----
{
  const D = join(V, "Deep");
  mkdirSync(D);
  const N = 8000;
  for (let i = 0; i < N; i++) writeFileSync(join(D, `${i}.md`), note(`d${i}`, `${i ? `parent: d${i - 1}\n` : ""}created: 2026-01-01\n`, `level ${i}`));
  const r = spawnSync(process.execPath, [SP, "tree", "/", "--vault", V, "--folder", "Deep", "-d", "30000"], {
    encoding: "utf8", timeout: 60000, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, SP_SLOT: "nope" },
  });
  assert(r.status === 0 && !(r.stderr ?? "").includes("RangeError"), `an ${N}-deep chain prints without a stack overflow (got ${r.status}: ${(r.stderr ?? "").slice(0, 120)})`);
}

// ---- review R2: another chat's slot claim is honoured ----
// A copy of sp.mjs beside a fake _obs-dev folder, so the claims it reads are
// this test's own. Slot zz (port 9923); its vault is a scratch folder, so even
// a call that gets past the claim reaches no real vault (and there's none on
// that port to answer).
{
  const X = join(ROOT, "claims-sandbox");
  mkdirSync(join(X, "_obs-dev", "scripts"), { recursive: true });
  mkdirSync(join(X, "_obs-dev", "claims"));
  mkdirSync(join(X, "repo", "scripts"), { recursive: true });
  writeFileSync(join(X, "_obs-dev", "scripts", "obs-dev.mjs"), "// placeholder for the test\n");
  writeFileSync(join(X, "repo", "scripts", "sp.mjs"), (spawnSync("cat", [SP], { encoding: "utf8" }).stdout ?? ""));
  const ZV = join(X, "Claude Dev Vault ZZ");
  mkdirSync(join(ZV, "F"), { recursive: true });
  writeFileSync(join(ZV, "F", "a.md"), note("z1", "created: 2026-01-01\n", "zed"));
  const claim = (c: Record<string, unknown> | null): void => {
    const p = join(X, "_obs-dev", "claims", "zz.json");
    if (c) writeFileSync(p, JSON.stringify({ slot: "zz", ...c }));
    else writeFileSync(p, "{not json");
  };
  const open = (): Run => {
    const r = spawnSync(process.execPath, [join(X, "repo", "scripts", "sp.mjs"), "open", "z1", "--folder", "F"], {
      encoding: "utf8", timeout: 15000, env: { ...process.env, SP_SLOT: "zz", OBS_DEV_OWNER: "me" },
    });
    return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "", timedOut: !!r.error };
  };
  const now = Date.now();
  claim({ owner: "other", purpose: "their test", lastUsed: now });
  let r = open();
  assert(r.status === 1 && r.err.includes("claimed by another chat") && r.err.includes("their test"), `a live claim by another chat refuses (${r.err.trim()})`);
  claim({ owner: "other", lastUsed: now - 30 * 86_400_000, holdForever: true });
  assert(open().err.includes("claimed by another chat"), "a claim held for good refuses however old");
  claim({ owner: "other", lastUsed: now - 30 * 86_400_000, holdUntil: now + 3_600_000 });
  assert(open().err.includes("claimed by another chat"), "a claim held until a later time refuses");
  claim({ owner: "other", lastUsed: now - 3 * 3_600_000, idleMs: 8 * 3_600_000 });
  assert(open().err.includes("claimed by another chat"), "the claim's own idle window counts");
  for (const [c, what] of [
    [{ owner: "other", lastUsed: now - 3 * 3_600_000 }, "a lapsed claim"],
    [{ owner: "me", lastUsed: now }, "my own claim"],
    [null, "an unreadable claim file"],
  ] as Array<[Record<string, unknown> | null, string]>) {
    claim(c);
    r = open();
    assert(r.status === 1 && !r.err.includes("claimed by another chat") && /isn't reachable|SAFETY ABORT/.test(r.err), `${what} doesn't refuse (it goes on to the app: ${r.err.trim()})`);
  }
  // Fix review: a long purpose is cut with an ellipsis, not mid-word.
  const long = "stashpad fix/some-branch: a purpose long enough to pass the eighty character cut-off TAILWORD";
  claim({ owner: "other", purpose: long, lastUsed: now });
  r = open();
  assert(r.err.includes("…)") && !r.err.includes("TAILWORD"), `a long claim purpose ends with an ellipsis (${r.err.trim()})`);
}

// ---- fix review (R2): symlinked _trash / _attachments, folder case, --live, `--folder --` ----
{
  const S = join(V, "SecLinks");
  mkdirSync(S);
  writeFileSync(join(S, "Home.md"), note("__root__", "stashpadSecure: k9\n", "Home"));
  writeFileSync(join(S, "one.stashsec"), "x");
  const OUT3 = join(ROOT, "Outside3");
  mkdirSync(OUT3);
  writeFileSync(join(OUT3, "a.stashsec"), "x");
  writeFileSync(join(OUT3, "b.stashsec"), "x");
  writeFileSync(join(OUT3, "c.stashatt"), "x");
  symlinkSync(OUT3, join(S, "_trash"));
  symlinkSync(OUT3, join(S, "_attachments"));
  const ls = sp(["ls", "/", "--vault", V, "--folder", "SecLinks"]);
  assert(ls.status === 0 && /secure folder: 1 encrypted note\./.test(ls.out) && !ls.out.includes("deleted"), `a _trash linked outside the vault isn't counted (${ls.out.trim()})`);
  const info = sp(["info", "--vault", V, "--folder", "SecLinks"]);
  assert(info.status === 0 && !info.out.includes("attached file"), `an _attachments linked outside the vault isn't counted (${info.out.trim()})`);
  // The folder itself may be a link to another folder inside the vault: its
  // own notes still count (the guard is only for _trash / _attachments).
  symlinkSync(S, join(V, "SecAlias"));
  const alias = sp(["ls", "/", "--vault", V, "--folder", "SecAlias"]);
  assert(alias.status === 0 && /secure folder: 1 encrypted note\./.test(alias.out), `a --folder linked inside the vault still counts its notes (${alias.status}: ${alias.out.trim()} ${alias.err.trim()})`);

  // A case-insensitive disk (APFS) finds "f" for "F": refused, naming the spelling.
  if (existsSync(join(V, "f"))) {
    const c = sp(["ls", "/", "--vault", V, "--folder", "f"]);
    assert(c.status === 1 && c.err.includes("spelled “F” on disk") && c.out === "", `a folder given in the wrong letter case is refused (${c.status}: ${c.err.trim()})`);
    const c2 = sp(["ls", "/", "--vault", V, "--folder", "cyc"]);
    assert(c2.status === 1 && c2.err.includes("spelled “Cyc” on disk"), "…for any folder");
    // Fix review 3: a wrong-case PARENT is caught even when a symlink further
    // along the path would hide it from a resolved-path check.
    mkdirSync(join(V, "Proj", "Work"), { recursive: true });
    writeFileSync(join(V, "Proj", "Work", "w.md"), note("www", "created: 2026-01-01\n", "work note"));
    symlinkSync(join(V, "Proj", "Work"), join(V, "Proj", "Link"));
    const c3 = sp(["ls", "/", "--vault", V, "--folder", "proj/Link"]);
    assert(c3.status === 1 && c3.err.includes("spelled “Proj/Link” on disk") && c3.out === "", `a wrong-case parent before a symlink is refused (${c3.status}: ${c3.err.trim()})`);
    const c4 = sp(["ls", "/", "--vault", V, "--folder", "Proj/Link"]);
    assert(c4.status === 0 && c4.out.includes("www"), "the right spelling through the link reads");
  }
  // Fix review 3: a bad slot names the variable it came from.
  const bad = sp(["ls", "/", "--folder", "F"], { SP_SLOT: "", OBS_DEV_SLOT: "zzz" });
  assert(bad.status === 1 && bad.err.includes('OBS_DEV_SLOT="zzz"'), `a bad OBS_DEV_SLOT is named as such (${bad.err.trim()})`);
  const bad2 = sp(["ls", "/", "--folder", "F"], { SP_SLOT: "zzz", OBS_DEV_SLOT: "ae" });
  assert(bad2.status === 1 && bad2.err.includes('SP_SLOT="zzz"'), `a bad SP_SLOT is named as such (${bad2.err.trim()})`);
  const ok = sp(["ls", "/", "--vault", V, "--folder", "F"]);
  eq(ok.status, 0, "the right spelling still reads");

  const live = sp(["info", "--live", "--vault", V, "--folder", "F"]);
  assert(live.status === 1 && live.err.includes("applies to a secure folder only") && live.out === "", `info --live on a plain folder is refused (${live.status}: ${live.err.trim()})`);

  const dd = sp(["ls", "/", "--vault", V, "--folder", "--"]);
  assert(dd.status === 1 && dd.err.includes("--folder needs a value"), `--folder -- is a missing value (${dd.status}: ${dd.err.trim()})`);
}

// ---- 0.670.0: targets for the verbs that change notes, help, the default folder ----
// Slot "nope": a call whose target is accepted dies at the slot check, before
// any connection, so "isn't an obs-dev slot" means the target was taken.
{
  const W = join(V, "Writes");
  mkdirSync(W);
  writeFileSync(join(W, "Home.md"), note("__root__", "", "Home"));
  writeFileSync(join(W, "a.md"), note("buyx12", "created: 2026-01-01\n", "Groceries"));
  writeFileSync(join(W, "b.md"), note("n2", "created: 2026-01-02\n", "Buy eggs"));
  writeFileSync(join(W, "c.md"), note("n3", "created: 2026-01-03\n", "## Stuff to Add"));
  writeFileSync(join(W, "d.md"), note("zq9", "created: 2026-01-04\n", "Twice"));
  writeFileSync(join(W, "e.md"), note("zr8", "created: 2026-01-05\n", "twice"));
  const run = (...a: string[]) => sp(["--vault", V, "--folder", "Writes", ...a]);
  const TAKEN = "isn't an obs-dev slot";
  for (const [args, want, what] of [
    // L388: an empty target isn't the root.
    [["move", "n2", ""], "target is empty", "move to an empty destination"],
    [["move", "n2", "///"], "target is empty", "move to ///"],
    [["add", "", "text"], "target is empty", "add under an empty parent"],
    [["add", "  ", "text"], "target is empty", "add under spaces"],
    [["ls", ""], "target is empty", "ls of an empty target"],
    [["done", ""], "target is empty", "done with an empty target"],
    [["move", "n2", "/"], TAKEN, "move to /"],
    [["move", "n2", "."], "target is empty", "move to ."],
    [["move", "n2", "Groceries/"], "has an empty part", "move to a path ending in an unset variable"],
    [["add", "/Groceries/", "x"], "has an empty part", "add under one"],
    [["done", "Groceries//x"], "has an empty part", "done with an empty part inside"],
    [["move", "n2", "/."], "has a . or .. part", "move to /."],
    [["done", "Groceries/.."], "has a . or .. part", "done with .."],
    [["add", "/.", "x"], "has a . or .. part", "add under /."],
    // L389: add wants its parent spelled out.
    [["add", "buy", "milk"], "nothing was added", "add with the / forgotten"],
    [["add", "buyx", "milk"], "nothing was added", "add under part of an id"],
    [["add", "twice", "x"], "more than one note is titled", "add under a title two notes have"],
    [["add", "/", "buy milk"], TAKEN, "add at the top"],
    [["add", "buyx12", "milk"], TAKEN, "add under a whole id"],
    [["add", "stuff to add", "x"], TAKEN, "add under a whole title (case and # ignored)"],
    [["add", "/stuff", "x"], TAKEN, "add under a /path matched by words"],
    // L389: an id prefix that is also in a title.
    [["done", "buy"], "Give the whole id", "done with a word that starts an id and is in a title"],
    [["move", "buy", "/"], "Give the whole id", "move of one"],
    [["move", "n3", "buy"], "Give the whole id", "move to one"],
    [["done", "buyx"], TAKEN, "done with an unambiguous id prefix"],
    [["done", "eggs"], TAKEN, "done with a word of one title"],
    // L391: help only on its own.
    [["add", "/", "-h"], "put -- before it", "add of the text -h"],
    [["find", "eggs", "--help"], "put -- before it", "--help after other words"],
    [["add", "/", "--", "-h"], TAKEN, "-h after --"],
    [["add", "/", " "], "needs note text", "add of blank text"],
    [["find", " "], "needs a query", "find of a blank query"],
  ] as Array<[string[], string, string]>) {
    const r = run(...args);
    assert(r.status === 1 && r.err.includes(want), `${what}: “${want}” (got ${r.status}: ${r.err.trim()} ${r.out.slice(0, 60)})`);
    eq(r.out, "", `${what}: nothing printed to stdout`);
  }
  const read = run("cat", "buy");
  assert(read.status === 0 && read.out.includes("id: buyx12"), "reads still take an id prefix first");
  eq(run("ls", "Groceries/").status, 0, "reads still take a trailing slash");
  for (const a of [["-h"], ["add", "--help"], ["help"]]) eq([sp(a).status, sp(a).out.includes("Default folder: Alpha")], [0, true], `${a.join(" ")} prints the help`);
  const def = sp(["ls", "--vault", V]);
  assert(def.status === 1 && def.err.includes("Alpha is the default"), `no --folder: the test folder, named when it's missing (${def.err.trim()})`);
  mkdirSync(join(V, "Stashpad"));
  mkdirSync(join(V, "Alpha"));
  writeFileSync(join(V, "Stashpad", "r.md"), note("real1", "", "real note"));
  writeFileSync(join(V, "Alpha", "t.md"), note("test1", "", "test note"));
  const d2 = sp(["ls", "--vault", V]);
  assert(d2.status === 0 && d2.out.includes("test1") && !d2.out.includes("real1"), "no --folder reads Alpha, not Stashpad");
}
