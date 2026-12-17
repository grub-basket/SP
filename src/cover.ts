import type { TFile } from "obsidian";

/** Which notes are covered ("obscured": blurred on screen only), for code with no
 *  plugin or view at hand. Set once by the plugin. 0.692.1: out of note-picker.ts,
 *  for the embeds. */
let check: (file: TFile) => boolean = () => false;
export function setCoverCheck(f: (file: TFile) => boolean): void { check = f; }
export const isCoveredFile = (file: TFile): boolean => check(file);
/** What stands where a covered note's words would be. */
export const COVERED_TITLE = "Hidden note";
