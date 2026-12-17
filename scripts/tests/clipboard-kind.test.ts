// 0.697.0 (review lows T3158): text that comes with a picture of itself is pasted
// as text; a copied picture, with or without its <img> in HTML, as a picture.
import "./stubs/dom";
import { withoutWebPictures } from "../../src/md-text";
import { leavesPictures, pastedFiles, transferIsRichText, withoutPictures } from "../../src/clipboard-kind";
import { pasteTextInto, richClipboardToMarkdown } from "../../src/rich-paste";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const png = { name: "image.png", type: "image/png" } as File;
const clip = (data: Record<string, string>, files: File[] = [], itemsOnly = false): DataTransfer => ({
  types: [...Object.keys(data), ...(files.length ? ["Files"] : [])],
  files: itemsOnly ? [] : files,
  items: [...Object.keys(data).map(() => ({ kind: "string", getAsFile: () => null })), ...files.map((f) => ({ kind: "file", getAsFile: () => f }))],
  getData: (t: string) => data[t] ?? "",
}) as unknown as DataTransfer;

const wordHead = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=Generator content="Microsoft Word 15"><link rel=File-List href="file:///C:/Temp/filelist.xml"><!--[if gte mso 9]><xml><o:Author>Some One</o:Author></xml><![endif]--><style><!-- p.MsoNormal {margin:0cm;} --></style></head>`;
const wordText = `${wordHead}<body lang=EN-GB><!--StartFragment--><p class=MsoNormal><b>Plan</b> for <i>May</i><o:p></o:p></p><!--EndFragment--></body></html>`;
const wordPicture = `${wordHead}<body><!--StartFragment--><p class=MsoNormal><!--[if gte vml 1]><v:shape alt="A chart"/><![endif]--><![if !vml]><img width=40 height=40 src="file:///C:/Temp/clip_image002.png" alt="Sales > costs"><![endif]><o:p>&nbsp;</o:p></p><!--EndFragment--></body></html>`;

const cases: [string, DataTransfer, number][] = [
  ["Word, text", clip({ "text/plain": "Plan for May\r\n", "text/html": wordText, "text/rtf": "{\\rtf1}" }, [png]), 0],
  ["Word, a picture in the document", clip({ "text/plain": " ", "text/html": wordPicture, "text/rtf": "{\\rtf1}" }, [png]), 1],
  ["Excel, cells", clip({ "text/plain": "A\tB\r\n1\t2\r\n", "text/html": `<html><head><style><!--table {}--></style></head><body><table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table></body></html>`, "text/rtf": "{\\rtf1}" }, [png]), 0],
  ["Excel, a chart", clip({ "text/html": `<html><body><img src="file:///C:/Temp/clip_image001.png"></body></html>` }, [png]), 1],
  ["PowerPoint, text in a box", clip({ "text/plain": "Our goals", "text/html": `<html><body><p style='margin:0'><span style='font-size:18.0pt'>Our goals</span></p></body></html>`, "text/rtf": "{\\rtf1}" }, [png]), 0],
  ["PowerPoint, a slide", clip({ }, [png]), 1],
  ["Chrome, Copy image", clip({ "text/html": `<meta charset='utf-8'><img src="https://example.com/a.png" alt="A cat > a dog"/>` }, [png]), 1],
  ["a browser that adds the picture's address", clip({ "text/plain": "https://example.com/a.png", "text/uri-list": "https://example.com/a.png", "text/html": `<a href="https://example.com/"><img src="https://example.com/a.png" alt='He said "x > y"'></a>` }, [png]), 1],
  ["a macOS screenshot, in the items only", clip({}, [png], true), 1],
  ["a file copied in Finder", clip({ "text/plain": "report.pdf" }, [{ name: "report.pdf" } as File]), 1],
  ["two files copied in Explorer", clip({}, [png, png]), 2],
  ["plain text", clip({ "text/plain": "hello" }), 0],
  ["text from a web page", clip({ "text/plain": "hello", "text/html": "<b>hello</b>" }), 0],
];
for (const [name, data, n] of cases) __eq(pastedFiles(data).length, n, name);
__eq(transferIsRichText(null), false, "nothing");

// The text keeps no link to the pictures Word left in its own temporary folder.
__eq(withoutPictures(`<p>a<img width=1 src="file:///C:/T/x.png">b<img src="https://e.com/y.png"><IMG SRC='file:///z'></p>`).body.innerHTML, `<p>ab<img src="https://e.com/y.png"></p>`, "local pictures go, others stay");
{
  const app = { vault: {} } as never; // the stub hands the HTML back as it is
  const md = richClipboardToMarkdown(clip({ "text/plain": "a", "text/html": `<b>a</b><img src="file:///C:/T/x.png">` }, [png]), app);
  __eq(md, "<b>a</b>", "pasted without the broken picture");
  __eq(richClipboardToMarkdown(clip({ "text/plain": "a", "text/html": `<p>a<img src="file:///C:/T/x.png"></p>` }, [png]), app), null, "no formatting left: the plain text is pasted");
}

// 0.697.1 (blind review): a secure folder takes no picture at all, only its
// description; and whoever pastes is told when pictures stay behind.
__eq(withoutPictures(`<p>a<img alt="x > 1" src="https://e.com/y.png"><img src=https://e.com/z.png>b<img alt="t" src="file:///z"></p>`, true).body.innerHTML, "<p>ab</p>", "no pictures at all; a description that could be markup goes too");
__eq(withoutPictures(`<p>a <img alt="a cat" src="https://e.com/y.png"></p>`, true).body.innerHTML, "<p>a a cat</p>", "any other description stays");
const withPicture = wordText.replace("</i>", `</i><img src="file:///C:/Temp/clip_image001.png">`);
const left: [string, DataTransfer, boolean, boolean][] = [ // [name, clipboard, normal box, secure box]
  ["Word, only text", clip({ "text/plain": "Plan for May", "text/html": wordText }, [png]), false, false],
  ["Word, text with a picture", clip({ "text/plain": "Plan for May", "text/html": withPicture }, [png]), true, true],
  ["Word, a picture alone (pasted as a picture)", clip({ "text/plain": " ", "text/html": wordPicture }, [png]), false, false],
  ["a web page with a picture", clip({ "text/plain": "a", "text/html": `a<img src="https://e.com/y.png">` }), false, true],
  ["Copy image", clip({ "text/html": `<img src="https://e.com/y.png">` }, [png]), false, false],
  ["plain text about an <img>", clip({ "text/plain": `<img src="file:///a">` }), false, false],
];
for (const [name, data, normal, secure] of left) {
  __eq(leavesPictures(data), normal, name);
  __eq(leavesPictures(data, true), secure, name + " (secure)");
}
{
  const app = { vault: {} } as never;
  const data = clip({ "text/plain": "a b", "text/html": `<b>a</b> b<img src="https://e.com/y.png">` });
  __eq(richClipboardToMarkdown(data, app, true), "<b>a</b> b", "secure: formatted, without the web picture");
  __eq(richClipboardToMarkdown(clip({ "text/plain": "a b", "text/markdown": "**a** b ![](https://e.com/y.png)", "text/html": `<b>a</b> b<img src="https://e.com/y.png">` }), app, true), "<b>a</b> b", "secure: nor one from the app's own Markdown");
  __eq(richClipboardToMarkdown(data, app), `<b>a</b> b<img src="https://e.com/y.png">`, "elsewhere the web picture stays");
}

// 0.697.2 (blind review): nothing pasted into a secure folder loads from the web.
const live: [string, string, string][] = [
  ["![a](https://e.com/y.png)", "\\![a](https://e.com/y.png)", "a picture"],
  ["![a]( <HTTP://e.com/y (1).png> \"t\")", "\\![a]( <HTTP://e.com/y (1).png> \"t\")", "with a title"],
  ["![a][r]\n\n[r]: https://e.com/y.png", "\\![a][r]\n\n[r]: https://e.com/y.png", "by reference"],
  ["![R  s] ![r s][]\n\n[r s]: <https://e.com/y.png>", "\\![R  s] \\![r s][]\n\n[r s]: <https://e.com/y.png>", "by a short one"],
  ["![[a]](https://e.com/y.png)", "\\![[a]](https://e.com/y.png)", "brackets in its description"],
  ["\\![a](https://e.com) \\\\![a](https://e.com)", "\\![a](https://e.com) \\\\\\![a](https://e.com)", "a backslash before it, and an escaped one"],
  ["**Wow**![see](https://e.com) `x` ![b](https://e.com)", "**Wow**\\![see](https://e.com) `x` \\![b](https://e.com)", "a mark before a link, and one after code"],
  ["<b>x</b> <IMG alt='a > b' src=\"https://e.com/y.png\"/>", "<b>x</b> &lt;IMG alt='a > b' src=\"https://e.com/y.png\"/>", "a tag, and only that one"],
  ["<iframe\n src=https://e.com/a/b></iframe>", "&lt;iframe\n src=https://e.com/a/b></iframe>", "a frame, over two lines"],
  ["<video poster='//e.com/p.png'>", "&lt;video poster='//e.com/p.png'>", "a poster"],
  ["<source srcset=\"a.png 1x, https://e.com/b.png 2x\">", "&lt;source srcset=\"a.png 1x, https://e.com/b.png 2x\">", "a set"],
  ["<p title=\">\" style=\"background:url('https://e.com/y.png')\">", "&lt;p title=\">\" style=\"background:url('https://e.com/y.png')\">", "a style"],
  ["<image href=https://e.com/y.svg> <object data=\"https://e.com\">", "&lt;image href=https://e.com/y.svg> &lt;object data=\"https://e.com\">", "other things that fetch"],
];
for (const [md, want, name] of live) { __eq(withoutWebPictures(md), want, name); __eq(withoutWebPictures(want), want, name + ", twice"); }

// 0.697.3 (blind review): what can't load anything is never changed.
const code = [
  "const a: List<Object> = new Map<string, Array<img>>(); if (a < b && c > d) style = 1;",
  "if (![1, 2].includes(x)) arr[i](y); let v = vec![1, 2]; #![allow(dead_code)] if [![ $a ]]; then",
  "return <Card style={{ background: \"red\" }} onClick={() => go(<b>x</b>)}><img src={logo} alt=\"a\" /><Avatar src=\"https://e.com/a.png\" /></Card>;",
  "<form action=\"https://e.com/send\" style=\"color: red\"><input type=\"text\" name=\"a\"><a href=\"https://e.com\">l</a><img src=\"logo.png\"></form>",
  ".a > b { background: url(https://e.com/y.png); } /* <b style=x> */ @import \"https://e.com/a.css\";",
  "curl -s https://e.com/a <in.txt >out.txt; [ \"$a\" ] && echo \"![x]\" | sed 's/<[^>]*>//g'",
  "/<img\\b[^>]*src=\"(https?:\\/\\/[^\"]+)\"/gi; /(?<!\\\\)!\\[([^\\]]*)\\]\\((.*?)\\)/; std::vector<int> v;",
  "![[Note]] ![a](y.png) ![a](data:image/png;base64,AA==) [l](https://e.com) ![r]\n\n[r]: y.png\n[other]: https://e.com",
  "<!-- <img src=\"https://e.com/y.png\"> --> <https://e.com/y.png> 1 < 2",
];
for (const c of code) for (const t of [c, "```\n" + c + "\n```", "- ~~~js\n  " + c + "\n  ~~~"]) __eq(withoutWebPictures(t), t, "unchanged: " + t);
const loads = "![a](https://e.com/y.png) <img src=\"https://e.com/y.png\">";
for (const t of ["```html\n" + loads + "\n```", "> ```\n> " + loads + "\n> ```", "`" + loads + "`", "a ``" + loads + "`` b"]) __eq(withoutWebPictures(t), t, "in code, also a picture: " + t);
{ // long text that almost matches
  const t0 = Date.now();
  for (const t of ["![".repeat(20000), "<a b=c/d".repeat(5000), "<a " + "b/".repeat(20000), "<a b=" + "c/".repeat(20000), "![" + "[a]".repeat(10000), "<!--".repeat(5000)]) __eq(withoutWebPictures(t) === t, true, "odd text: " + t.slice(0, 10));
  __eq(Date.now() - t0 < 3000, true, "and in good time: " + (Date.now() - t0));
}

const paste = (data: Record<string, string>, before = "", after = "", secure = true): string => {
  const ta = { value: before + after, selectionStart: before.length, selectionEnd: before.length, setSelectionRange() { /* none */ }, dispatchEvent: () => true, ownerDocument: null } as unknown as HTMLTextAreaElement;
  return pasteTextInto(ta, clip(data), { vault: {} } as never, secure) ? ta.value : "(plain)";
};
__eq(paste({ "text/plain": "x", "text/html": `Wow!<a href="https://e.com">x</a> ![](https://e.com/y.png)` }), `Wow!<a href="https://e.com">x</a> \\![](https://e.com/y.png)`, "the result is checked, whatever it came from");
__eq(paste({ "text/plain": "hi ![](https://e.com/z.png)", "text/html": `<p>hi <img alt="![](https://e.com/z.png)" src="https://e.com/y.png"></p>` }), "hi \\![](https://e.com/z.png)", "so is the plain text, when it has a picture's description");
__eq(paste({ "text/plain": "![](https://e.com/z.png)", "text/html": "<p>![](https://e.com/z.png)</p>" }), "\\![](https://e.com/z.png)", "or is one itself");
__eq(paste({ "text/plain": "hi", "text/html": `<p>hi</p>` }), "(plain)", "nothing in it: the browser's own paste");
__eq(paste({ "text/plain": "![](https://e.com/z.png)", "text/html": "<!-- obsidian --><p><img src='https://e.com/z.png'></p>" }), "(plain)", "Obsidian's own copy, as it is");
__eq(paste({ "text/plain": "![i](https://e.com/y.png)", "text/html": `<img src="https://e.com/y.png" alt="i">` }), "\\![i](https://e.com/y.png)", "only a picture, with its Markdown as plain text");
__eq(paste({ "text/plain": "a: List<Object>;", "text/html": "<div><span>a: List&lt;Object&gt;;</span></div>" }), "(plain)", "code from an editor: the browser's own paste");
__eq(paste({ "text/plain": "a\t![](https://e.com/z.png)\n1\t2", "text/html": "<table><tr><td>a</td></tr></table>" }).includes("\\![]("), true, "and a table's cells");

// 0.697.4 (blind review): pasted into code that's already in the box, nothing changes.
{
  const badge = "[![b](https://e.com/b.svg)](https://e.com)", script = `<script src="https://e.com/a.js"></script>`;
  const editor = { "text/plain": badge + script, "text/html": "<span>x</span>" }; // unchanged: the browser's own paste
  const rich = { "text/plain": "x", "text/html": `<p><b>x</b> ${badge}</p>` };
  for (const [before, after] of [["```html\n", "\n```"], ["> a\n> ```\n> ", "\n> ```"], ["- ```\n  ", ""], ["see `", "` there"]]) {
    __eq(paste(editor, before, after), before + badge + script + after, "a badge and a script into code: " + before);
    // 0.712.0: formatted text goes in as its plain text, and no second fence closes the block.
    for (const secure of [true, false]) {
      __eq(paste(rich, before, after, secure), `${before}x${after}`, "its plain text, not Markdown: " + before);
      __eq(paste({ "text/plain": "a\r\nb", "text/html": `<pre><code>a\nb</code></pre><img src="https://e.com/y.png">` }, before, after, secure), `${before}a\nb${after}`, "a sample, without a fence of its own: " + before);
      __eq(paste({ "text/plain": "a\tb\n1\t2", "text/html": "<table><tr><td>a</td><td>b</td></tr></table>" }, before, after, secure), `${before}a\tb\n1\t2${after}`, "cells, not a table: " + before);
      __eq(paste({ "text/html": "<style>p{}</style><h1>T</h1><p>a <b>b</b><br>c</p>" }, before, after, secure), `${before}T\na b\nc${after}`, "no plain text: its words, line by line: " + before);
      __eq(paste({ "text/html": `<img src="https://e.com/y.png">` }, before, after, secure), "(plain)", "nothing but a picture: " + before);
      __eq(paste({ "text/plain": "x" }, before, after, secure), "(plain)", "plain text: the browser's own paste: " + before);
    }
  }
  // 0.712.2: one backtick before the caret is no code, and no pasted text ends the code it's in.
  const pic = "![b](https://e.com/b.svg)", link = { "text/plain": "x", "text/html": `<p><a href="https://e.com">x</a></p>` };
  for (const secure of [true, false]) __eq([paste(link, "a ` b ", "", secure), paste(link, "a ` b ", "\n`", secure)], [`a \` b ${link["text/html"]}`, `a \` b ${link["text/html"]}\n\``], "a link after a stray backtick stays one");
  for (const [before, after] of [["see `", "` there"], ["a ` b ", ""], ["a ` ", " ` b"], ["", " ` b"]]) for (const data of [rich, editor, { "text/plain": "a` " + pic, "text/html": "<p><b>a`</b> " + pic + "</p>" }, { "text/plain": "a ` " + pic + " ` b", "text/html": "<p><i>a</i></p>" }, { "text/plain": "x", "text/html": "<p><b>a</b> `" + pic + "`</p>" }]) {
    const out = paste(data, before, after), now = out === "(plain)" ? before + data["text/plain"] + after : out;
    __eq(withoutWebPictures(now), now, `nothing loads from the web: ${before}|${after} ${data["text/plain"]}`);
  }
  __eq(paste(editor, "```\nx\n```\n"), "```\nx\n```\n" + badge.replace("!", "\\!") + script, "after the code: the badge is caught");
  __eq(paste(editor, "> ```\n> x\n"), "> ```\n> x\n" + badge.replace("!", "\\!") + script, "below a quote with open code too");
  __eq(withoutWebPictures(script + `<link rel="stylesheet" href="https://e.com/a.css">`), script + `<link rel="stylesheet" href="https://e.com/a.css">`, "Obsidian never loads these");
  __eq(paste({ "text/plain": "```\r\n" + badge + "\r\n```\r\nend", "text/html": "<span>x</span>" }), "(plain)", "Windows line endings: code is still code");
  __eq(paste({ "text/plain": "a\r\n" + badge, "text/html": "<span>x</span>" }), "a\n" + badge.replace("!", "\\!"), "and a changed text has the box's own");
}

// Broken HTML, for the real parser only (run inside Obsidian).
if (typeof document !== "undefined") {
  const I = `<img src="https://e.com/y.png">`;
  for (const html of [`<!-- don't --><b>x</b>${I}<p>it's</p>`, `<b>x</b><p title=it's>a</p>${I}<p>it's</p>`, `<b>5 < 6 don't</b>${I}<p>it's</p>`, `<b>x</b><img/src="https://e.com/y.png"/alt=it's>`, `<b>x</b><image src="https://e.com/y.png">`, `<b>x</b><img src="https://e.com/y.png" `.trimEnd() + ">", `<b>x</b><noscript>${I}</noscript>`]) {
    const data = clip({ "text/plain": "x it's", "text/html": html }, [png]);
    __eq(leavesPictures(data, true), true, "seen: " + html);
    __eq(/<img/i.test(withoutPictures(html, true).body.innerHTML), false, "gone: " + html);
    __eq(/https/.test(paste({ "text/plain": "x it's", "text/html": html })), false, "not pasted: " + html);
  }
}
