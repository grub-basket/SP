/* Pure tests for src/secure-tags.ts (0.632.0: the #tags in a secure note's
 * text, kept in its sealed header as bodyTags). */
import { secureBodyTags, secureNoteTags, withBodyTags, SECURE_MAX_BODY_TAGS, SECURE_MAX_TAG_LENGTH } from "../../src/secure-tags";
import { secureFindHaystack, secureIsTaskTagged } from "../../src/secure-note-state";
import { applyHeaderPatch } from "../../src/secure-header-patch";
import { validateSecureHeader, type SecureNoteHeader } from "../../src/secure-note-format";
import { siftMatch } from "../../src/types";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const H = (over: Partial<SecureNoteHeader> = {}): SecureNoteHeader => ({
  v: 1, id: "a1", parent: "__root__", created: "2026-12-01T10:00:00.000Z", title: "T",
  tags: [], links: [], attachments: [], fm: {}, ...over,
});
const T = secureBodyTags;

// ---- what counts as a tag ----
{
  __eq(T("Buy milk #errand and #home/kitchen"), ["errand", "home/kitchen"], "tags after spaces, nested with /");
  __eq(T("#idea first\nsecond line #two"), ["idea", "two"], "at the start of the text and of a line");
  __eq(T("x\t#tab"), ["tab"], "after a tab");
  __eq(T("see #todo. and #next, then #last!"), ["todo", "next", "last"], "punctuation ends a tag");
  __eq(T("#2024-review #snake_case"), ["2024-review", "snake_case"], "digits with a hyphen, underscores");
  __eq(T("#fff is a colour"), ["fff"], "a hex-looking word is a tag (as in Obsidian)");
  __eq(T("#a/b/"), ["a/b"], "trailing slash dropped");
  __eq(T("#Tag #tag #TAG"), ["Tag"], "matched without case, first spelling kept");
  __eq(T("#café #日本語 #emoji\u{1F642}"), ["café", "日本語", "emoji\u{1F642}"], "letters in any language, emoji");
  __eq(T("#タグ、次"), ["タグ"], "CJK punctuation ends a tag");
  __eq(T("#café"), ["café"], "kept in NFC");
}

// ---- what doesn't ----
{
  __eq(T("# Heading\n## Sub"), [], "headings");
  __eq(T("##double"), [], "a second # straight after the first");
  __eq(T("#123 #1/2 #"), [], "digits only, a bare #");
  __eq(T("(#paren) a#b \\#escaped"), [], "# not after a space or line start");
  __eq(T("https://x.com/page#frag [[Note#Heading]] [x](#anchor)"), [], "links and anchors");
  __eq(T("```\n#nope\n```\n#yes"), ["yes"], "fenced code block");
  __eq(T("~~~js\n#nope\n~~~"), [], "tilde fence with an info string");
  __eq(T("````\n```\n#nope\n````\n#yes"), ["yes"], "a shorter fence inside a longer one doesn't close it");
  __eq(T("```\n#nope"), [], "an unclosed fence runs to the end");
  __eq(T("```a`b\n#yes"), ["yes"], "a ``` line with a backtick after it is not a fence");
  __eq(T("`#nope` #yes"), ["yes"], "inline code");
  __eq(T("``a ` #nope`` #yes"), ["yes"], "inline code with a double-backtick fence");
  // Blind review: a stray backtick doesn't hide the next paragraphs' tags.
  __eq(T("don't use a ` here\n\n#lost tag\n\nlater `code`"), ["lost"], "a stray backtick stays in its paragraph");
  __eq(T("a `span\nover two lines #nope` then #yes"), ["yes"], "a code span may still cross a single line break");
  __eq(T("`#a`\n#b"), ["b"], "a line start after a code span is still a line start");
  // Blind review round 2.
  __eq(T("- item with a stray ` backtick\n- another item #tag and `code`"), ["tag"], "a stray backtick stays in its list item");
  __eq(T("## Heading `x\nSome text #tag `y`"), ["tag"], "a heading is one line");
  __eq(T("> quote with ` stray\n> more #tag `z`"), [], "two quote lines are one paragraph: the span covers the tag (as in Markdown)");
  __eq(T("> quote with ` stray\n\n> more #tag `z`"), ["tag"], "two quoted paragraphs are two blocks");
  __eq(T("a stray ` here\r\n\r\n#later and `x`"), ["later"], "Windows line ends");
  __eq(T("`code`#tag %%c%%#also"), [], "# straight after code or a comment isn't after a space");
  __eq(T("`code` #tag"), ["tag"], "after code and a space it is (negative control)");
  // Blind review round 3.
  __eq(T("%% the ` key is broken %%\nSome #a and `code`\n\nLater #b"), ["a", "b"], "a backtick inside a comment stays inside it");
  __eq(T("%%\nnote with ` stray\n%%\n#a `x`\n\n#b"), ["a", "b"], "same, over lines");
  __eq(T("`%% not a comment` #yes"), ["yes"], "%% inside code is code");
  __eq(T("stray ` x\n---\n#tag and `code`"), ["tag"], "a setext / rule line ends the block");
  __eq(T("Title ` x\n===\n#tag `y`"), ["tag"], "setext heading");
  __eq(T("| a ` b |\n| #tag | `c` |"), ["tag"], "each table row is its own block");
  __eq(T("use `` for empty, #tag and a ` later"), ["tag"], "a run of two never pairs with a run of one");
  __eq(T("\\` #tag \\`"), ["tag"], "escaped backticks are plain");
  __eq(T("\\\\`#nope`"), [], "an escaped backslash, then real code");
  __eq(T("> a `code\n> #notag` b"), [], "one quoted paragraph is one block");
  __eq(T("a `code\n2024. #notag` b"), [], "a number other than 1 doesn't interrupt a paragraph");
  __eq(T("1. a ` stray\n2. #tag `x`"), ["tag"], "but it does start the next item of a list");
  // Blind review round 4.
  __eq(T("- a stray ` here\n\t- follow up #todo and `code`"), ["todo"], "a tab-nested list item starts a block");
  __eq(T("- a stray ` here\n    - follow up #todo and `code`"), ["todo"], "a four-space-nested one too");
  __eq(T("1. a stray ` here\n\t1. follow up #todo and `code`"), ["todo"], "nested ordered items too");
  __eq(T("\\%% not a comment %% #tag"), ["tag"], "a backslash doesn't move a comment");
  __eq(T("> a `x\n>\n> #tag `y`"), ["tag"], "a bare > line is a paragraph break in a quote");
  __eq(T("> a `x\nmore #notag` y"), [], "a line right after a quote continues it");
  __eq(T("%%\n~~~\n%%\n#tag"), ["tag"], "a fence line inside a comment is part of the comment");
  __eq(T("- item\n\t```\n\t#include\n\n\t```\n#tag"), ["tag"], "a tab-indented fence inside a list item");
  __eq(T("```\n%% #nope\n```\n#yes"), ["yes"], "%% inside a fence is code, not a comment");
  __eq(T("%% #nope %% #yes"), ["yes"], "comment");
  __eq(T("%%\n#nope\n%%\n#yes"), ["yes"], "comment over lines");
  __eq(T("plain text"), [], "no #");
  __eq(T(undefined as unknown as string), [], "not text");
}

// ---- caps ----
{
  const many = Array.from({ length: SECURE_MAX_BODY_TAGS + 50 }, (_, i) => `#t${i}`).join(" ");
  const got = T(many);
  __eq(got.length, SECURE_MAX_BODY_TAGS, "at most SECURE_MAX_BODY_TAGS");
  __eq(got[0], "t0", "the first ones are kept");
  const long = "a".repeat(SECURE_MAX_TAG_LENGTH);
  __eq(T(`#${long} #${long}b #ok`), [long, "ok"], "a tag over the length cap is left out, one at the cap kept");
}

// ---- withBodyTags / secureNoteTags ----
{
  const h = H({ tags: ["task"] });
  const w = withBodyTags(h, "a #idea and #Task");
  __eq(w.bodyTags, ["idea", "Task"], "worked out from the text");
  __eq(h.bodyTags, undefined, "input not changed");
  __eq(w.tags, ["task"], "own tags left alone");
  __assert(!("bodyTags" in withBodyTags(H({ bodyTags: ["old"] }), "no tags now")), "removed when the text has none");
  __eq(secureNoteTags(w), ["task", "idea"], "own first, then the text's, without case duplicates");
  __eq(secureNoteTags(H({ tags: ["a", 5 as unknown as string, ""], bodyTags: ["b", "A"] })), ["a", "b"], "non-text and empty skipped");
  __eq(secureNoteTags(null), [], "no header");
  // A #task in the text never makes a task (as in the plain list).
  __assert(!secureIsTaskTagged(H({ bodyTags: ["task"] })), "#task in the text is not a task");
  __assert(secureIsTaskTagged(H({ tags: ["task"] })), "own task tag still is (negative control)");
}

// ---- Find / Search see them ----
{
  const hd = withBodyTags(H({ title: "Groceries" }), "Groceries\nmilk #errand");
  __assert(siftMatch("#errand", secureFindHaystack(hd)), "Find matches a #tag from the text without the body");
  __assert(siftMatch("errand groceries", secureFindHaystack(hd)), "and as a word with the title");
  __assert(!siftMatch("#errand", secureFindHaystack(H({ title: "Groceries" }))), "not without bodyTags (negative control)");
}

// ---- the header ----
{
  __eq(validateSecureHeader(H({ bodyTags: ["a", "b/c"] })), null, "bodyTags accepted");
  __assert(validateSecureHeader(H({ bodyTags: "a" as unknown as string[] })) !== null, "bodyTags not a list: refused");
  __assert(validateSecureHeader(H({ bodyTags: [""] })) !== null, "an empty tag: refused");
  __assert(validateSecureHeader(H({ fm: { bodyTags: ["x"] } })) !== null, "fm can't carry bodyTags");
  const r = applyHeaderPatch(H({ bodyTags: ["idea"] }), { tagsAdd: ["task"] });
  __eq(r.next.bodyTags, ["idea"], "a patch keeps bodyTags");
  __eq(r.next.tags, ["task"], "and changes only the own tags");
  let threw = false;
  try { applyHeaderPatch(H(), { fm: { bodyTags: ["x"] } }); } catch { threw = true; }
  __assert(threw, "a patch can't set bodyTags through fm");
}
