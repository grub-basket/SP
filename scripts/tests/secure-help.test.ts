/* Pure tests for src/secure-help.ts (0.629.0: the settings Help tab's secure
 * folders entry). The key list must match the keys the secure list really
 * handles, read from src/secure-view.ts's own source, so the entry can't drift
 * from the code. */
import { readFileSync } from "node:fs";
import {
  activeChords, SECURE_HELP_HONEST, SECURE_HELP_NOT_YET, SECURE_HELP_WORKS,
  SECURE_KEY_COMMANDS, SECURE_KEYS_TAKEN, SECURE_TAB_KEY_COMMANDS,
} from "../../src/secure-help";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

/** Every `matchBinding(e, b.<id>)` in a source text, as a sorted set. */
const handled = (src: string): string[] =>
  [...new Set([...src.matchAll(/matchBinding\(\s*e\s*,\s*b\.([A-Za-z]+)\s*\)/g)].map((m) => m[1]))].sort();

// ---- the key list matches src/secure-view.ts ----
{
  const src = readFileSync("src/secure-view.ts", "utf8");
  const listed = [...SECURE_KEY_COMMANDS, ...SECURE_KEYS_TAKEN].map(String).sort();
  __eq(handled(src), listed, "every key the secure list handles is listed (or marked as taken), and nothing else");
  // Negative controls: the comparison notices a key added to, or dropped
  // from, the secure list.
  const added = src + "\nif (matchBinding(e, b.cloneNote)) {}\n";
  __assert(JSON.stringify(handled(added)) !== JSON.stringify(listed), "a new key in secure-view.ts is noticed");
  const dropped = src.split("matchBinding(e, b.setColor)").join("false");
  __assert(JSON.stringify(handled(dropped)) !== JSON.stringify(listed), "a key removed from secure-view.ts is noticed");
  __eq(new Set(SECURE_KEY_COMMANDS).size, SECURE_KEY_COMMANDS.length, "no id listed twice");
}

// ---- the tab's own keys match the view's secure key handler ----
// (src/view.ts onSecureKeyDown, the part before it hands the key to the list)
{
  const view = readFileSync("src/view.ts", "utf8");
  const start = view.indexOf("private onSecureKeyDown(");
  const end = view.indexOf("open?.handleKey(e, b)", start);
  __assert(start > 0 && end > start, "found onSecureKeyDown and its hand-off to the list");
  const block = view.slice(start, end);
  const tabKeys = [...SECURE_TAB_KEY_COMMANDS].map(String).sort();
  __eq(handled(block), tabKeys, "the tab's own keys are exactly the ones onSecureKeyDown handles before the list");
  __assert(JSON.stringify(handled(block + "matchBinding(e, b.cloneNote)")) !== JSON.stringify(tabKeys), "a new tab key is noticed");
}

// ---- every listed id has a label and description in COMMAND_META ----
// (read from the source: settings.ts imports `obsidian`, which can't load here)
{
  const settings = readFileSync("src/settings.ts", "utf8");
  const meta = settings.slice(settings.indexOf("export const COMMAND_META"));
  const ids = new Set([...meta.slice(0, meta.indexOf("\n];")).matchAll(/\{\s*id:\s*"([A-Za-z]+)"/g)].map((m) => m[1]));
  __assert(ids.size > 40, "COMMAND_META ids were read");
  for (const id of [...SECURE_KEY_COMMANDS, ...SECURE_TAB_KEY_COMMANDS]) __assert(ids.has(id), `${id} is in COMMAND_META`);
}

// ---- activeChords mirrors matchBinding ----
{
  __eq(activeChords(undefined), [], "no binding");
  __eq(activeChords({ primary: "", secondary: "", preferRight: false }), [], "nothing bound");
  __eq(activeChords({ primary: "E", secondary: "", preferRight: true }), ["E"], "primary alone fires, whatever preferRight says");
  __eq(activeChords({ primary: "", secondary: "Mod+E", preferRight: false }), ["Mod+E"], "secondary alone fires");
  __eq(activeChords({ primary: "E", secondary: "Mod+E", preferRight: false }), ["E"], "both set: primary unless preferRight");
  __eq(activeChords({ primary: "E", secondary: "Mod+E", preferRight: true }), ["Mod+E"], "both set, preferRight: secondary");
  __eq(activeChords({ primary: "E", secondary: "Mod+E", preferRight: true, useBoth: true }), ["E", "Mod+E"], "useBoth: both");
}

// ---- wording: kinds of things only, and honest ----
{
  const all = [...SECURE_HELP_WORKS, ...SECURE_HELP_NOT_YET, ...SECURE_HELP_HONEST].join(" ");
  __assert(/design goal, not a guarantee/.test(all), "says it's a goal, not a guarantee (design §8)");
  __assert(!/never touches disk|guarantee[sd]? (that|the)/i.test(all), "no promise that nothing ever reaches disk");
}
