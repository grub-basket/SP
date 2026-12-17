/* 0.672.0: a folder that becomes a secure folder while an import is writing into
 * it: the import stops, and nothing it wrote stays there unencrypted. */
import { fakeApp } from "./fake-app";
import { importFromFileMap, ImportRefused } from "../../src/stash-package";
import { setSecureWriteGuard, holdsNoPlain, noPlainReason } from "../../src/secure-write-guard";
import { startConverting, stopConverting } from "../../src/convert-busy";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const te = new TextEncoder();
const note = (id: string, body: string): Uint8Array => te.encode(`---\nid: ${id}\nparent: __root__\n---\n${body}\n`);
const bundle = () => ({
  "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: [] })),
  "attachments/one.png": te.encode("1"), "attachments/two.png": te.encode("2"),
  "notes/a.md": note("a", "A ![[one.png]]"), "notes/b.md": note("b", "B"), "notes/c.md": note("c", "C"),
});
type F = ReturnType<typeof fakeApp>;
const inD = (f: F): string[] => [...f.files.keys()].filter((p) => p.startsWith("D/")).sort();

/** Import into D; the folder turns secure when `at` is about to be written. */
async function runWith(at: string, opts: Record<string, unknown> = {}, meanwhile?: (f: F) => void, seen?: (p: string, file: unknown) => void): Promise<{ f: F; e: unknown; reg: Set<string> }> {
  const f = fakeApp(); f.mkdirs("D"); f.putText("D/mine.md", "---\nid: mine\n---\nmine\n");
  let secure = false;
  const get = (f.app as any).vault.getAbstractFileByPath;
  if (seen) (f.app as any).vault.getAbstractFileByPath = (p: string) => { const x = get(p); seen(p, x); return x; };
  f.hooks.failCreate = (p) => { if (p === at) { secure = true; meanwhile?.(f); } return false; };
  setSecureWriteGuard((p) => secure && (p === "D" || p.startsWith("D/")));
  const reg = new Set<string>();
  let e: unknown = null;
  try { await importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: reg, ...opts }); } catch (x) { e = x; }
  setSecureWriteGuard(null);
  return { f, e, reg };
}

async function run(): Promise<void> {
  for (const at of ["D/_attachments/one.png", "D/_attachments/two.png", "D/a.md", "D/b.md", "D/c.md"]) {
    const { f, e, reg } = await runWith(at);
    __eq([e instanceof ImportRefused, (e as ImportRefused)?.leftBehind, inD(f), [...reg]], [true, 0, ["D/mine.md"], []], `turned while writing ${at}: stopped, all of it removed, ids free again`);
  }
  { // a note changed meanwhile is the user's: it stays, and is counted
    const { f, e } = await runWith("D/b.md", {}, (g) => g.putText("D/a.md", "---\nid: a\n---\nmy own words\n"));
    __eq([(e as ImportRefused).leftBehind, inD(f)], [1, ["D/a.md", "D/mine.md"]], "a note changed since stays");
  }
  { // 0.672.3 (review): renamed since (Stashpad does, after an edit of the first line), untouched or edited, or moved away
    const renamed = async (to: string, body?: string) => {
      let file: any = null;
      const r = await runWith("D/b.md", {}, (g) => {
        g.files.set(to, g.files.get("D/a.md")!); g.files.delete("D/a.md");
        if (body) g.putText(to, `---\nid: a\n---\n${body}\n`);
        if (file) file.path = to;
      }, (p, f) => { if (p === "D/a.md") file = f; });
      return [(r.e as ImportRefused).leftBehind, inD(r.f), r.f.files.has("E/a.md")];
    };
    __eq(await renamed("D/renamed.md"), [0, ["D/mine.md"], false], "a renamed note is removed where it is now");
    __eq(await renamed("D/renamed.md", "my own words"), [1, ["D/mine.md", "D/renamed.md"], false], "renamed and changed: stays, and is counted");
    __eq(await renamed("E/a.md"), [0, ["D/mine.md"], true], "moved out to a folder that isn't secure: left there");
  }
  { // a caller with its own list gets it, and removes the files itself
    const made: string[] = [];
    const { f, e } = await runWith("D/b.md", { createdPaths: made, stripReserved: false });
    __eq([e instanceof ImportRefused, made.length > 0, made.every((p) => f.files.has(p))], [true, true, true], "own list: left to the caller");
  }
  { // never secure: as before
    const { f, e } = await runWith("nothing");
    __eq([e, inD(f).length], [null, 6], "not secure: everything comes in");
  }
  // being converted on this device counts, for the folders inside it too
  startConverting("X/Y");
  __eq([holdsNoPlain("X/Y"), holdsNoPlain("X/Y/_attachments/p.png"), holdsNoPlain("X"), holdsNoPlain("X/Yes"), holdsNoPlain("")], [true, true, false, false, false], "converting");
  __eq(noPlainReason("X/Y"), "is being made into a secure folder", "converting: not called a secure folder yet");
  stopConverting("X/Y");
  __eq(holdsNoPlain("X/Y"), false, "converting: over");
}
await run();
