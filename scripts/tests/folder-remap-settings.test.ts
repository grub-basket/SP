/* 0.691.0 (review lows, T3197): the folders quick capture and the Focus list put
 * new notes in follow a renamed folder, through the real settings remap. */
(globalThis as any).window ??= globalThis;
import StashpadPlugin from "../../src/main";
import { DEFAULT_SETTINGS } from "../../src/settings";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

async function run(): Promise<void> {
  const p: any = Object.create(StashpadPlugin.prototype);
  let saves = 0;
  Object.assign(p, {
    app: { vault: { adapter: {} } },
    settings: { ...structuredClone(DEFAULT_SETTINGS), lastCaptureFolder: "Work/Inbox", focusCreateFolder: "Work" },
    store: { getConfigFolder: () => "", getConfigMirrors: () => [] },
    encPrefsMoves: { remap: (x: unknown) => x, settle: async () => { /* none */ } },
    saveSettings: async () => { saves++; }, persistSettingsQuiet: async () => { saves++; },
  });
  await p.remapFolderPathInSettings("Work", "Job");
  __eq([p.settings.lastCaptureFolder, p.settings.focusCreateFolder, saves], ["Job/Inbox", "Job", 1], "both follow, saved once");
  await p.remapFolderPathInSettings("Other", "Else");
  __eq([p.settings.lastCaptureFolder, saves], ["Job/Inbox", 1], "another folder's rename leaves them, and saves nothing");
}
await run();
export {};
