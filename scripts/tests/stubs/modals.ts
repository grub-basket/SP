// 0.616.0: stands in for src/modals.ts when the tests bundle the real
// src/stash-crypto.ts. Only resolveStashBytes uses the modal, and no test calls
// it; opening one here would be a test bug, so it throws.
export type StashPasswordResult = { kind: "cancel" } | { kind: "later" } | { kind: "ok"; value: string };
export class StashPasswordModal {
  constructor(..._args: unknown[]) { throw new Error("StashPasswordModal isn't available in unit tests."); }
  open(): void { /* never reached */ }
}
