import { PlainFilesModal } from "../secure-plain-list";
import type { ReadableItem, ReadableKind } from "./types";

const files = (n: number): string => (n === 1 ? "1 ordinary file" : `${n} ordinary files`);

/** Ordinary files in secure folders (RL-12; until 0.709.0 a line in the folder). */
export const secureFiles: ReadableKind = {
  id: "secure-files",
  heading: "Files in secure folders that aren't encrypted",
  why: "They were put there by another app, another device or while the folder was locked. Encrypt them, or move them to another folder.",
  count: (n) => `${files(n)} in a secure folder`,
  find: async (plugin) => {
    const out: ReadableItem[] = [];
    for (const at of plugin.secureMarkerFolders()) {
      const found = await plugin.plainFilesInSecure(at);
      if (!found?.length) continue;
      out.push({
        key: `secure:${at}`, size: found.length, where: at, what: files(found.length),
        quiet: plugin.securePlain.takes(at),
        open: { label: found.length === 1 ? "Show file" : "Show files", run: () => new PlainFilesModal(plugin.app, at, found, (f) => (plugin.isFileObscured(f) ? null : f.name)).open() },
        encrypt: {
          label: plugin.secureSessionFor(at)?.isOpen ? "Encrypt" : "Unlock and encrypt",
          run: async () => { await plugin.securePlain.encryptNow(at); const left = await plugin.plainFilesInSecure(at); return !left ? "The folder couldn't be looked at afterwards, so some files may still be readable." : left.length ? "" : null; },
        },
      });
    }
    return out;
  },
};
