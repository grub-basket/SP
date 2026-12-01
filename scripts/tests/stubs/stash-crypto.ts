// Test stub for src/stash-crypto.ts, used ONLY when bundling src/folder-keystore.ts
// for scripts/tests/folder-keystore.test.ts (see run.mjs). The real module imports
// `obsidian` (modals), which can't load outside the app. The keystore tests cover
// file handling, not crypto, so these must never be called.
export type StashKdf = { id: string } & Record<string, unknown>;
export async function encryptStash(): Promise<never> { throw new Error("stub: encryptStash not available in unit tests"); }
export async function decryptStash(): Promise<never> { throw new Error("stub: decryptStash not available in unit tests"); }
