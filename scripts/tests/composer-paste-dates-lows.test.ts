/* 0.664.4 (review lows, composer group 4): tables, paste, typed dates and the @ popup. */
(globalThis as any).window ??= globalThis;
import { detectTable, formatTable } from "../../src/md-tables";
import { parseSpreadsheetTSV } from "../../src/excel-paste";
import "./stubs/dom";
import { richClipboardToMarkdown } from "../../src/rich-paste";
import { parseNaturalDate, formatNaturalDate } from "../../src/natural-date";
import { ComposerAutocomplete } from "../../src/composer-autocomplete";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const __eq: (a: unknown, b: unknown, m: string) => void;

// L62, L125, L319: text with a | above a table isn't its header.
{
  const text = "Options: yes | no\n| a | b |\n| - | - |\n| 1 | 2 |";
  const t = detectTable(text, text.length - 3);
  __eq([t?.lines.length, t?.delimIdx, t?.caretLine, t && text.slice(0, t.blockStart)], [3, 1, 2, "Options: yes | no\n"], "the table starts at its own header");
  __eq(t && formatTable(t).lines[0], "| a   | b   |", "which stays the header");
  __eq([detectTable(text, 3), detectTable("| - | - |\n| 1 | 2 |", 12)], [null, null], "no table in the text above, nor without a header");
}

// L210: quotes in a web table's cells are text; a spreadsheet's are quoting.
__eq(parseSpreadsheetTSV('"hello"\t"a" and "b"\n""\tx'), [['"hello"', '"a" and "b"'], ['""', "x"]], "quotes kept");
__eq(parseSpreadsheetTSV('"a\tb"\t"say ""hi"""\n"1\n2"\tx'), [["a\tb", 'say "hi"'], ["1\n2", "x"]], "quoted cells still read");

// L128, L142: which pastes are converted.
{
  const clip = (d: Record<string, string>): any => ({ getData: (k: string) => d[k] ?? "" });
  const app = (v?: boolean): any => ({ vault: { getConfig: (k: string) => (k === "autoConvertHtml" ? v : undefined) } });
  const own = { "text/html": "<b>x</b>", "text/plain": "x", "text/markdown": "**x** from the app" };
  __eq(richClipboardToMarkdown(clip(own), app()), "**x** from the app", "an app's own Markdown is used");
  __eq(richClipboardToMarkdown(clip(own), app(false)), null, "Obsidian's auto convert HTML off: plain text");
  __eq(richClipboardToMarkdown(clip({ ...own, "text/html": "<div><span>  if x:</span><br><span>    y</span></div>" }), app()), null, "a code editor's copy isn't formatting");
}

// L235, L287: typed dates.
{
  const at = (s: string, now = new Date(2026, 5, 15, 10)): string | null => { const r = parseNaturalDate(s, { now: now.getTime() }); return r && formatNaturalDate(r); };
  __eq([at("9.12"), at("12.09.2026"), at("25.12"), at("12.25.2026"), at("9/12"), at("2026.09.12")], ["2026-12-09", "2026-09-12", "2026-12-25", "2026-12-25", "2026-09-12", "2026-09-12"], "dates with dots");
  __eq([at("at 10.30"), at("3.30pm"), at("12.09.2026 15:20"), at("tomorrow at 9.05"), at("sep 12 at 3pm"), at("15:00")], ["2026-06-15 10:30", "2026-06-15 15:30", "2026-09-12 15:20", "2026-06-16 09:05", "2026-09-12 15:00", "2026-06-15 15:00"], "times still read");
  // 0.664.6: a dot time needs no "at" once the day is given.
  __eq([at("tomorrow 9.30"), at("friday 10.30"), at("12.09.2026 9.30"), at("at 12.09.2026"), at("on 9.12"), at("at 10")], ["2026-06-16 09:30", "2026-06-19 10:30", "2026-09-12 09:30", "2026-09-12", "2026-12-09", "2026-06-15 10:00"], "dot times after a day");
  __eq([at("9.12 at 3pm"), at("9.12 10:30"), at("12.10 14:00"), at("9.12 at 10.30"), at("9.12 10.30"), at("9.12 next year"), at("on 9.12 at 15:00")],
    ["2026-12-09 15:00", "2026-12-09 10:30", "2026-10-12 14:00", "2026-12-09 10:30", "2026-12-09 10:30", "2027-12-09", "2026-12-09 15:00"], "a dotted date with a time or a year");
  __eq([at("3 p.m."), at("3.30 p.m. tomorrow"), at("ship 9.30"), at("tomorrow 25.30")], ["2026-06-15 15:00", "2026-06-16 15:30", null, null], "p.m. with dots, and what isn't a date");
  __eq([at("9.30 on 9.12"), at("9.30 9.12"), at("9.30 on the 9.12"), at("8.05 the 9.12"), at("9.30"), at("tomorrow 24.00"), at("at the 9:30")],
    ["2026-12-09 09:30", "2026-12-09 09:30", "2026-12-09 09:30", "2026-12-09 08:05", "2026-06-15 09:30", "2026-06-16 00:00", "2026-06-15 09:30"], "the time first, and a dot that can only be a time");
  const tz = process.env.TZ; process.env.TZ = "America/New_York";
  const spring = new Date(2026, 2, 8, 0, 30), fall = new Date(2026, 10, 1, 0, 30);
  __eq([at("today at 9am", spring), at("tonight", fall), at("at 9am", fall)], ["2026-03-08 09:00", "2026-11-01 20:00", "2026-11-01 09:00"], "right on the days the clocks change");
  if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
}

// L129: a sentence after @ isn't a date just because NLD finds one in it.
{
  const nld = { parseDate: (s: string) => (/today|heute/.test(s) ? { formattedString: "2026-06-15", moment: { isValid: () => true } } : /morgen/.test(s) ? { formattedString: "2026-06-16", moment: { isValid: () => true } } : null) };
  const a: any = new ComposerAutocomplete({ vault: { getConfig: () => undefined }, plugins: { plugins: { "nldates-obsidian": nld } } } as any, { value: "" } as any);
  __eq([a.resolvePhrase("today we ship it", true), a.resolvePhrase("today", true)?.formatted, a.resolvePhrase("heute", true)?.formatted, a.resolvePhrase("heute morgen kaffee", true)], [null, "2026-06-15", "2026-06-15", null], "only a whole phrase");
}

// L209: a click elsewhere closes the popup.
{
  let closed = 0;
  const a: any = new ComposerAutocomplete({} as any, { value: "#ta and more", selectionStart: 10, selectionEnd: 10 } as any);
  Object.assign(a, { state: { kind: "tag", query: "ta", replaceStart: 0, replaceEnd: 3 }, close() { closed++; a.state = null; } });
  a.onCaretMove({ type: "click" });
  __eq(closed, 1, "closed");
}
export {};
