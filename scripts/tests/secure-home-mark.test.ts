/* Pure tests for src/secure-home-mark.ts (0.620.0: the secure mark on a secure
 * folder's Home note, decision Q10-A / Q14-A). */
import {
  HOME_SECURE_KEY, SECURE_HOME_EXPLAINER, addHeldFolders, cleanKeyId, cleanRemembered, dropRemembered, heldPrefs,
  homeBodyIsDefault, homeMarkFromText, homeMarkOf, isHomeText, markRemoved, markerKeyIdOf, pruneRemembered,
  remapRemembered, replaceHomeBody, secureHomeText, splitFrontmatter,
} from "../../src/secure-home-mark";
import { MARKER_REMOVAL_TTL_MS } from "../../src/secure-marker-merge";
import { secureFolderOf } from "../../src/secure-folder-rules";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const NOW = 1_800_000_000_000;
const K1 = "k1aaaaaa", K2 = "k2bbbbbb";

// Key ids.
__eq(cleanKeyId(` ${K1} `), K1, "a key id is trimmed");
__eq(cleanKeyId(""), null, "empty is not a key id");
__eq(cleanKeyId("a b"), null, "a space is not allowed");
__eq(cleanKeyId("a\nb"), null, "a newline is not allowed");
__eq(cleanKeyId(42), null, "a number is not a key id");
__eq(cleanKeyId("x".repeat(65)), null, "too long");

// The mark in parsed frontmatter: only on a real Home note.
__eq(homeMarkOf({ id: "__root__", [HOME_SECURE_KEY]: K1 }), K1, "a Home note's mark");
__eq(homeMarkOf({ id: "abc", [HOME_SECURE_KEY]: K1 }), null, "a normal note's mark doesn't count");
__eq(homeMarkOf({ id: "__root__" }), null, "a Home without a mark");
__eq(homeMarkOf({ id: "__root__", [HOME_SECURE_KEY]: ["x"] }), null, "a list is not a mark");
__eq(homeMarkOf(null), null, "no frontmatter");

// The new Home note: parses back to its own mark, body is the explainer.
{
  const text = secureHomeText(K1, "2026-11-26T09:00:00.000Z");
  __eq(homeMarkFromText(text), K1, "the new Home's mark reads back from its text");
  const sp = splitFrontmatter(text);
  __assert(!!sp, "the new Home has frontmatter");
  __eq(sp?.body, SECURE_HOME_EXPLAINER, "its body is the explainer");
  __assert(homeBodyIsDefault(sp?.body ?? "x"), "the explainer counts as Stashpad's own body");
}

// Reading the mark from text written by hand or by Obsidian.
__eq(homeMarkFromText(`---\nid: "__root__"\nstashpadSecure: '${K1}'\n---\nHome`), K1, "quoted values");
__eq(homeMarkFromText(`﻿---\r\nid: __root__\r\nstashpadSecure: ${K1}\r\n---\r\n`), K1, "BOM and CRLF");
__eq(homeMarkFromText(`---\nid: __root__\nstashpadSecure: ${K1} # set by Stashpad\n---\n`), K1, "a trailing comment");
__eq(homeMarkFromText(`---\nid: x1\nstashpadSecure: ${K1}\n---\n`), null, "not a Home note");
__eq(homeMarkFromText(`id: __root__\nstashpadSecure: ${K1}\n`), null, "no frontmatter block");
__eq(homeMarkFromText(`---\nid: __root__\nstashpadSecure: ${K1}\n`), null, "an unclosed block");
__eq(homeMarkFromText(`---\nid: __root__\n  stashpadSecure: ${K1}\n---\n`), null, "an indented (nested) key isn't the mark");
__eq(homeMarkFromText(`---\nid: __root__\n---\nstashpadSecure: ${K1}\n`), null, "the mark in the body doesn't count");

// Is this file a Home note at all (a renamed folder's Home keeps its old name)?
__assert(isHomeText(`---\nid: __root__\nparent: null\n---\nHome`), "a Home without the mark");
__assert(isHomeText(`---\nid: '__root__'\n---\n`), "quoted id");
__assert(!isHomeText(`---\nid: abc\n---\nHome`), "a normal note");
__assert(!isHomeText("plain text"), "no frontmatter");

// Body rules (Q11-A).
__assert(homeBodyIsDefault(""), "empty body");
__assert(homeBodyIsDefault("\nHome\n"), "the old default word");
__assert(!homeBodyIsDefault("My plans"), "the person's own text is kept");
__eq(replaceHomeBody(`---\nid: __root__\nx: 1\n---\nHome`, SECURE_HOME_EXPLAINER),
  `---\nid: __root__\nx: 1\n---\n${SECURE_HOME_EXPLAINER}`, "replacing the body keeps the frontmatter exactly");
__eq(replaceHomeBody("no frontmatter", "x"), null, "no frontmatter: nothing replaced");

// Remembered marks.
__eq(cleanRemembered({ "/Sec/": K1, "": K2, Bad: "a b", N: 3 }), { Sec: K1 }, "junk and the vault root dropped");
__eq(cleanRemembered(null), {}, "nothing stored");

// Removal stamps: only a live removal of the SAME key removes a remembered mark.
{
  const stamps = { Sec: { t: NOW - 1000, marker: null, was: K1 } };
  __assert(markRemoved("Sec", K1, stamps, NOW), "a removal of that key");
  __assert(markRemoved("sec", K1, stamps, NOW), "case-insensitive");
  __assert(!markRemoved("Sec", K2, stamps, NOW), "a removal of another key doesn't remove this one");
  __assert(!markRemoved("Sec", K1, { Sec: { t: NOW - 1000, marker: null } }, NOW), "a removal naming no key doesn't remove it");
  __assert(!markRemoved("Sec", K1, { Sec: { t: NOW - MARKER_REMOVAL_TTL_MS, marker: null, was: K1 } }, NOW), "an expired removal");
  __assert(!markRemoved("Sec", K1, { Sec: { t: NOW, marker: { keyId: K1 } } }, NOW), "a set stamp isn't a removal");
  const p = pruneRemembered({ Sec: K1, Other: K2 }, stamps, NOW);
  __eq(p.marks, { Other: K2 }, "pruning drops only the removed one");
  __assert(p.changed, "and says so");
  const q = pruneRemembered({ Other: K2 }, stamps, NOW);
  __assert(!q.changed, "nothing to prune");
  const kept = pruneRemembered({ Sec: K1 }, stamps, NOW, (f, k) => f === "Sec" && k === K1);
  __assert(!kept.changed, "a mark this device holds the key for is never pruned");
}

// Frontmatter closes only at `---` (Obsidian's rule), not YAML's `...`.
{
  __eq(homeMarkFromText(`---\nid: __root__\n...\nstashpadSecure: ${K1}\n---\n`), K1, "a `...` line doesn't close the block");
}

// What the hold reads: either source holds, the synced key id wins.
{
  const prefs = { Sec: { secure: { keyId: K1 } }, Plain: { encryptContent: true } as { secure?: { keyId: string } } };
  __eq(heldPrefs(prefs, {}), prefs, "no remembered marks: the prefs as they are");
  const held = heldPrefs(prefs, { Sec: K2, Plain: K2, Home: K1 });
  __eq(held.Sec?.secure?.keyId, K1, "a synced marker is not replaced by a remembered one");
  __eq(held.Plain, { encryptContent: true, secure: { keyId: K2 } }, "a remembered mark is added beside other prefs");
  __eq(held.Home?.secure?.keyId, K1, "a folder known only from its Home note holds");
  __eq(secureFolderOf("Home/a.md", held), "Home", "the hold sees it");
  __eq(secureFolderOf("Home/a.md", prefs), null, "without the remembered mark it wouldn't");
  __eq(markerKeyIdOf("Sec", prefs, { Sec: K2 }), K1, "the synced key id wins");
  __eq(markerKeyIdOf("home", prefs, { Home: K1 }), K1, "the remembered key id, any case");
  __eq(markerKeyIdOf("None", prefs, {}), null, "unmarked");
  __eq(heldPrefs(undefined, { A: K1 }).A?.secure?.keyId, K1, "no prefs at all");
}

// Q15-A: a folder holding encrypted notes is held by itself.
{
  const prefs = { Sec: { secure: { keyId: K1 } } } as Record<string, { secure?: { keyId: string } }>;
  __eq(addHeldFolders(prefs, []), prefs, "no sealed folders: the prefs as they are");
  const held = addHeldFolders(prefs, ["sec", "Loose", "", "/Deep/One/"]);
  __eq(held.Sec?.secure?.keyId, K1, "an already-held folder keeps its marker (any case)");
  __eq(held.sec, undefined, "and gets no second entry");
  __eq(held.Loose?.secure?.keyId, "", "a folder with encrypted notes and no mark holds");
  __eq(held[""], undefined, "the vault root is never held");
  __eq(secureFolderOf("Deep/One/x.md", held), "Deep/One", "the hold sees it");
  __eq(markerKeyIdOf("Loose", prefs, {}), null, "it names no key");
}

// Rename and forget.
{
  const r = remapRemembered({ A: K1, "A/B": K2, AB: K1 }, "A", "Z");
  const sorted = (m: Record<string, string>) => Object.keys(m).sort().map((k) => [k, m[k]]);
  __eq(sorted(r.marks), sorted({ Z: K1, "Z/B": K2, AB: K1 }), "a rename moves the folder and anything under it, not a sibling");
  __assert(!remapRemembered({ A: K1 }, "Q", "Z").changed, "an unrelated rename");
  __eq(dropRemembered({ Sec: K1, Other: K2 }, "sec").marks, { Other: K2 }, "forget, any case");
}
