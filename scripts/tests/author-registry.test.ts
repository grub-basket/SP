/* AuthorRegistry before its file is read, and names read back from file names
 * (0.653.38, phase 2 review (p) round 1 M1, M4). */
import { AuthorRegistry, adoptedAuthorName } from "../../src/author-registry";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const FILE = JSON.stringify({ version: 1, authors: {
  bob1: { id: "bob1", name: "Bob", role: "Design", firstSeen: "a", lastSeen: "a", renames: [{ from: "Rob", to: "Bob", at: "a" }] },
  cla1: { id: "cla1", name: "Claude", bot: true, firstSeen: "a", lastSeen: "a", renames: [] },
} });
const make = (read: () => Promise<string>) => {
  const disk = { text: FILE, writes: 0 };
  const adapter = { read: async () => { const t = await read(); return t || disk.text; }, exists: async () => true, mkdir: async () => {}, write: async (_p: string, t: string) => { disk.text = t; disk.writes++; } };
  return { disk, reg: new AuthorRegistry({ vault: { adapter } } as any, "P") };
};
const settle = () => new Promise((r) => setTimeout(r, 20));

{
  const { disk, reg } = make(async () => "");
  reg.record({ id: "ann1", name: "Ann" }, { silent: true });
  await settle();
  __eq(disk.writes, 0, "a record before load writes nothing");
  const a = reg.load(), b = reg.load();
  reg.record({ id: "ann1", name: "Ann", role: "Lead" }, { silent: true });
  await Promise.all([a, b]); await settle();
  const now = JSON.parse(disk.text).authors;
  __eq(Object.keys(now).sort(), ["ann1", "bob1", "cla1"], "the early record joins the others");
  __eq([now.bob1.renames.length, now.bob1.role, now.cla1.bot, now.ann1.role], [1, "Design", true, "Lead"], "history, roles and bot flags kept");
}
for (const [why, read] of [
  ["can't be read", async () => { throw Object.assign(new Error("EIO"), { code: "EIO" }); }],
  ["half-written", async () => FILE.slice(0, 40)],
] as const) {
  const { disk, reg } = make(read);
  await reg.load(); reg.record({ id: "ann1", name: "Ann" }); await settle();
  __eq([disk.writes, reg.get("ann1")?.name], [0, "Ann"], `a file that ${why} isn't written over`);
  reg.replaceAll([{ id: "ann1", name: "Ann" }]); await settle();
  __eq(disk.writes, 1, `${why}: a rebuild replaces it`);
}

const safe = (n: string): string => n.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "author";
const go = (from: string, to: string, cur: string, alias: string | null = null) => adoptedAuthorName(from, to, cur, alias, safe);
for (const n of ["José Núñez", "Jean-Luc O'Brien", "山田太郎", "Ann"]) {
  const f = `${safe(n)}-k3x9a1.md`;
  __eq(go(`Work/_authors/${f}`, `Job/_authors/${f}`, n), null, `folder renamed: ${n} stays`);
  __eq(go(`W/_authors/Old-k3x9a1.md`, `W/_authors/${f}`, n), null, `the page catching up with the name: ${n} stays`);
}
__eq(go("W/_authors/Ann-k3x9a1.md", "W/_authors/Ann-Lee-k3x9a1.md", "Ann"), "Ann Lee", "a page renamed by hand is adopted");
__eq(go("W/_authors/Ann-k3x9a1.md", "W/_authors/Jos-Nez-k3x9a1.md", "Ann", "José Núñez"), "José Núñez", "another device's rename: the page's own name");
__eq(go("W/_authors/Ann-k3x9a1.md", "W/_authors/Bea-k3x9a1.md", "Ann", "Ann"), "Bea", "an alias that isn't the new name");
