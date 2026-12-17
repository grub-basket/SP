/* 0.714.0 (RL-19): web pictures in secure notes: nothing is left that fetches from the
 * web, and which saved copy is shown. */
import { applyHeaderPatch } from "../../src/secure-header-patch";
import { validateSecureFileRefs, type SecureFileRef } from "../../src/secure-file-format";
import { copiesOf, cutWeb, loadedAt, pictureName, pictureType, PLACE, siteOf, webAddress, webSource, type Cuttable, type WebPicture } from "../../src/secure-web-pictures";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const U = "https://x.example/a.png", BASE = "app://obsidian.md/index.html";
class El implements Cuttable {
  constructor(readonly tagName: string, readonly now: Record<string, string>, readonly parentElement: El | null = null, readonly textContent = "", readonly childElementCount = 0) {}
  get attributes(): { name: string; value: string }[] { return Object.entries(this.now).map(([name, value]) => ({ name, value })); }
  getAttribute(n: string): string | null { return this.now[n] ?? null; }
  setAttribute(n: string, v: string): void { this.now[n] = v; }
  removeAttribute(n: string): void { delete this.now[n]; }
}
const cut = (tag: string, attributes: Record<string, string>, base = BASE): [Record<string, string>, WebPicture[]] => { const e = new El(tag, { ...attributes }), found: WebPicture[] = []; cutWeb(e, base, found); return [e.now, found]; };
const same = (tag: string, attributes: Record<string, string>, m: string): void => { __eq(cut(tag, attributes), [attributes, []], m); };

__eq(cut("IMG", { src: U, alt: "a  cat", width: "200" }), [{ alt: "a  cat", width: "200", [PLACE]: "0" }, [{ url: U, alt: "a cat", width: 200 }]], "a picture");
__eq(cut("img", { srcset: `pic.png 1x, ${U} 2x` }), [{ [PLACE]: "0" }, [{ url: U, alt: "" }]], "one of several sizes");
__eq(cut("img", { src: "app://local/a.png", srcset: U }), [{ src: "app://local/a.png" }, []], "one that still has a picture stays");
for (const tag of ["iframe", "video", "audio", "embed"]) __eq(cut(tag, { src: "https://y.example/b" }), [{ [PLACE]: "0" }, [{ url: "https://y.example/b", alt: "", link: true }]], `${tag}: a link`);
__eq([cut("video", { poster: U })[1].length, cut("object", { data: U })[1].length, cut("td", { background: U }), cut("image", { href: U }), cut("use", { "xlink:href": `${U}#a` }), cut("feImage", { href: U })], [1, 1, [{}, []], [{}, []], [{}, []], [{}, []]], "other things that load");
{
  const video = new El("video", {}), found: WebPicture[] = [];
  for (const n of ["1", "2"]) cutWeb(new El("source", { src: U + n }, video), BASE, found);
  __eq([video.now, found.map((p) => p.url)], [{ [PLACE]: "0" }, [`${U}1`]], "a video with its address inside: one link");
}
same("a", { href: U, title: `url(${U})` }, "a link");
same("span", { class: "internal-embed", src: "Some note#Part" }, "an embedded note");
same("img", { src: "data:image/gif;base64,R0" }, "a picture in the text");
same("img", { src: "file:///a/b.png", style: "width: 20px" }, "a picture on this device");
__eq(cut("span", { class: "internal-embed", src: U, alt: "a" }), [{ class: "internal-embed", alt: "a", [PLACE]: "0" }, [{ url: U, alt: "a", link: true }]], "an embed of an address");
for (const style of [`background:url(${U})`, "background:u\\72l(x)", "background: URL ( 'x')", `background:image-set('${U}' 1x)`, "--a: url(x)", "cursor:url(x),auto"]) __eq(cut("div", { style }), [{}, []], style);
same("path", { fill: "url(#grad)", "clip-path": "url('#a')", style: "mask: url(\"#b\")" }, "parts of the same drawing");
__eq(cut("rect", { fill: `url(${U}#f)`, mask: "url(//x.example/a)", x: "1" }), [{ x: "1" }, []], "a drawing that names one elsewhere");
{
  const found: WebPicture[] = [], mine = new El("b", { [PLACE]: "0" }); cutWeb(mine, BASE, found); __eq(mine.now, {}, "a mark of the note's own");
}
{
  const stays = (kind: string, text: string, inside = 0): boolean => { const e = new El("code", { class: `${kind} other` }, null, text, inside); cutWeb(e, BASE, []); return e.now.class === "other"; };
  const D = "language-mermaid", B = "language-base";
  __eq([`flowchart TD\n A@{ img: "${U}" }`, 'A@{ "\\x69mg": "x" }', `A@{\n  label: "a",\n  img: "${U}" }`, 'A["$$\\mmlToken{mglyph}[src=x]{}$$"]'].map((t) => stays(D, t)), Array(4).fill(true), "a diagram with a picture stays text");
  __eq(["flowchart TD\n A --> B", "A[$5] --> B[a@b.c]", "A[img] --> B{x}", "style A fill:#366,stroke:#f36", "A[a\\nb] --> C[$5]"].map((t) => stays(D, t)), Array(5).fill(false), "other diagrams are drawn");
  __eq(['---\ntitle: "\\x24\\x24a$$"\n---', "A[#36;#36;x]", 'A["$\\\n$x"]'].map((t) => stays(D, t)), Array(3).fill(true), "math in a diagram, spelled with escapes");
  __eq([`A@%%{a}%%{ img: "${U}" }`, `A@{ i%%{a}%%mg: "${U}" }`, 'A["$%%{a}%%$x$%%{a}%%$"]', "A[\\%%{a}%%x24]"].map((t) => stays(D, t)), Array(4).fill(true), "split by a directive");
  __eq(cut("span", { class: "math math-inline" })[0].class, "stashpad-secure-math math-inline", "a formula is kept from Obsidian");
  __eq([`formulas:\n  a: image("${U}")`, "image: note.cover", 'a: "\\x69mage(1)"'].map((t) => stays(B, t)), Array(3).fill(true), "a base with pictures");
  __eq(stays(B, "views:\n  - type: table"), false, "another base");
  __eq(stays(D, "flowchart TD", 1), true, "with HTML in it");
}
__eq(cut("div", { "data-callout-icon": `<svg><image href="${U}"/></svg>`, style: `--callout-icon:<svg></svg>` }), [{}, []], "a callout's icon as a drawing");
same("div", { "data-callout-icon": "lucide-pencil", style: "--callout-icon: lucide-pencil" }, "a callout's icon");
__eq(cut("img", { src: "https://www.youtube.com/watch?v=abc", width: "9" })[1], [{ url: "https://www.youtube.com/watch?v=abc", alt: "", link: true }], "a video written as a picture");
__eq(["javascript:alert(1)", "/a.png", "pic.png", "", "blob:x", "app://local/a", "#a"].map((v) => webAddress(v, BASE)), Array(7).fill(null), "not on the web");
__eq(["ht\ttps://x.example/a.png", "\\\\x.example\\a.png", "//x.example/a.png", "https:x.example/a.png", " \x01HTTPS://X.example/a.png"].map((v) => webAddress(v, BASE)), Array(5).fill(U), "addresses as a browser reads them");
__eq([webAddress("file://server/a.png", BASE), webAddress("ftp://x.example/a", BASE)], ["file://server/a.png", "ftp://x.example/a"], "a network share, and other ways out");
__eq([webAddress("/a.png", "http://localhost/"), webAddress("//x.example/a.png", "http://localhost/"), webAddress("https://localhost/_capacitor_file_/a", "https://localhost/")], [null, U, null], "on Android");

// ---- copies
const ref = (id: string, web?: SecureFileRef["web"]): SecureFileRef => ({ id, name: "a.png", type: "image/png", size: 1, ...(web ? { web } : {}) });
const files = [ref("c3", { url: U, at: "2026-12-03", got: "2026-12-01" }), ref("c1", { url: U, at: "2026-12-01" }), ref("plain"), ref("other", { url: `${U}?2`, at: "2026-12-09" })];
__eq(copiesOf(files, U).map((f) => f.id), ["c1", "c3"], "the copies of one address, the one shown last, whatever the order in the note");
__eq([loadedAt(files[0]), webSource(files[2]), webSource(ref("x", { url: 5 } as never))], ["2026-12-01", null, null], "when it was downloaded; an ordinary file; a broken entry");
__eq(validateSecureFileRefs([ref("x", { url: 5 } as never)]), null, "a broken entry never keeps a note from opening");
const H = { v: 1 as const, id: "a1", parent: "__root__", created: "2026", title: "T", tags: [], links: [], attachments: [], fm: {} };
const added = applyHeaderPatch(H, { filesAdd: [files[0]] });
__eq(added.next.files, [files[0]], "the entry keeps where it came from");
const gone = applyHeaderPatch(added.next, { filesRemove: ["c3"] });
__eq(applyHeaderPatch(gone.next, gone.inverse).next.files, [files[0]], "also after an Undo");

// ---- what was downloaded
const b = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
__eq(["\x89PNG\r\n", "\xff\xd8\xff\xe0", "GIF89a", "RIFF0000WEBP", "0000ftypavif", "<svg xmlns=''>", "<?xml version='1.0'?>\n<!-- a -->\n<svg>"].map((s) => pictureType(b(s))),
  ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/svg+xml", "image/svg+xml"], "kinds of picture");
__eq(["", "<!DOCTYPE html><html><svg></svg></html>", "not found", "%PDF-1.7"].map((s) => pictureType(b(s))), [null, null, null, null], "not pictures");
__eq([pictureName("https://x.example/my%20cat.jpeg?w=1", "image/webp"), pictureName("https://x.example/", "image/png"), siteOf("https://www.x.example/a")], ["my cat.webp", "picture.png", "x.example"], "names");
