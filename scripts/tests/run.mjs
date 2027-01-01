// Minimal test runner for the plugin's PURE (DOM-free) modules. esbuild
// transpiles a TS test entry to ESM in a temp file, we import it, and it throws
// on the first failed assertion. Run with `node scripts/tests/run.mjs`.
import esbuild from "esbuild";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { mkdtempSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

// 0.648.0: a stand-in for the `obsidian` package (it ships types only), so the
// vault-bound modules (stash-package, encryption-ops) can run against the
// in-memory vault in scripts/tests/fake-app.ts. Its YAML functions use the
// `yaml` package already in the pnpm store (a dependency of the toolchain).
const yamlDir = (() => {
  try {
    const hit = readdirSync("node_modules/.pnpm").filter((n) => n.startsWith("yaml@")).sort().pop();
    // The ESM build ("default" export): the CJS one requires `process`
    // dynamically, which an ESM bundle can't do.
    return hit ? resolve("node_modules/.pnpm", hit, "node_modules/yaml/browser/index.js") : null;
  } catch { return null; }
})();

// 0.615.0: src/folder-keystore.ts imports src/stash-crypto.ts, which pulls in
// `obsidian` (its password modal). Swap in a stub for that one import so the
// keystore's file handling can be unit-tested. Scoped to that importer only.
const stubs = {
  name: "test-stubs",
  setup(b) {
    // 0.653.42: the authorship tracker needs one dialog from modals.ts, which pulls in the whole UI.
    b.onResolve({ filter: /^\.\/modals$/ }, (a) => a.importer.endsWith("authorship-tracker.ts") ? { path: "modals", namespace: "no-ui" } : undefined);
    b.onLoad({ filter: /.*/, namespace: "no-ui" }, () => ({ contents: "export class ConfirmModal {}" }));
    // 0.683.0: a test that locks and opens real key files keeps the real one.
    const realKeys = /\/key-(file-signing|backups)\.test\.ts$/.test(String(b.initialOptions.entryPoints?.[0] ?? ""));
    b.onResolve({ filter: /^\.\/stash-crypto$/ }, (args) =>
      !realKeys && args.importer.replace(/\\/g, "/").endsWith("src/folder-keystore.ts")
        ? { path: resolve("scripts/tests/stubs/stash-crypto.ts") }
        : undefined);
    // 0.616.0: the secure-note tests use the REAL stash-crypto.ts (its raw-key
    // envelopes are what's under test). Its only app-bound import is the
    // password modal, which these tests never open: stub just that.
    b.onResolve({ filter: /^\.\/modals$/ }, (args) =>
      args.importer.replace(/\\/g, "/").endsWith("src/stash-crypto.ts")
        ? { path: resolve("scripts/tests/stubs/modals.ts") }
        : undefined);
    // 0.648.0: see yamlDir above.
    b.onResolve({ filter: /^obsidian$/ }, () => ({ path: resolve("scripts/tests/stubs/obsidian.ts") }));
    b.onResolve({ filter: /^yaml$/ }, () => {
      if (!yamlDir) throw new Error("the `yaml` package isn't in node_modules/.pnpm (needed by scripts/tests/stubs/obsidian.ts)");
      return { path: yamlDir };
    });
  },
};

const ENTRIES = [
  "scripts/tests/regex-guard.test.ts",
  "scripts/tests/folder-remap-settings.test.ts",
  "scripts/tests/new-tag-row.test.ts",
  "scripts/tests/leftover-rest-text.test.ts",
  "scripts/tests/leftover-rest-copy.test.ts",
  "scripts/tests/leftover-rest-imports.test.ts",
  "scripts/tests/config-layout.test.ts",
  "scripts/tests/settings-store.test.ts",
  "scripts/tests/key-choices.test.ts",
  "scripts/tests/composer-popup.test.ts",
  "scripts/tests/search-parent.test.ts",
  "scripts/tests/render-scope.test.ts",
  "scripts/tests/sub-link.test.ts",
  "scripts/tests/folder-panel-divider.test.ts",
  "scripts/tests/settings-sync.test.ts",
  "scripts/tests/md-tables.test.ts",
  "scripts/tests/suggest-match.test.ts",
  "scripts/tests/excel-paste.test.ts",
  "scripts/tests/clipboard-kind.test.ts",
  "scripts/tests/formatting-toolbar.test.ts",
  "scripts/tests/phone-bar.test.ts",
  "scripts/tests/deep-link-markdown.test.ts",
  "scripts/tests/showcase-shapes.test.ts",
  "scripts/tests/safe-filename.test.ts",
  "scripts/tests/drafts.test.ts",
  "scripts/tests/draft-tombstones.test.ts",
  "scripts/tests/draft-match.test.ts",
  "scripts/tests/focus-time.test.ts",
  "scripts/tests/task-complete.test.ts",
  "scripts/tests/note-actions.test.ts",
  "scripts/tests/date-prefix.test.ts",
  "scripts/tests/obscure-reblur.test.ts",
  "scripts/tests/conflict-copy.test.ts",
  "scripts/tests/notification-text.test.ts",
  "scripts/tests/attachment-split.test.ts",
  "scripts/tests/folder-icon-merge.test.ts",
  "scripts/tests/folder-keystore.test.ts",
  "scripts/tests/secure-note.test.ts",
  "scripts/tests/recovery-key.test.ts",
  "scripts/tests/secure-folder-rules.test.ts",
  "scripts/tests/encryption-rename-path.test.ts",
  "scripts/tests/folder-rename-marks.test.ts",
  "scripts/tests/secure-keys-lows.test.ts",
  "scripts/tests/secure-marker-merge.test.ts",
  "scripts/tests/secure-home-mark.test.ts",
  "scripts/tests/secure-session.test.ts",
  "scripts/tests/secure-drafts.test.ts",
  "scripts/tests/sealed-drafts.test.ts",
  "scripts/tests/draft-history.test.ts",
  "scripts/tests/kept-settings.test.ts",
  "scripts/tests/secure-lock-save.test.ts",
  "scripts/tests/secure-load-order.test.ts",
  "scripts/tests/secure-rekey-io.test.ts",
  "scripts/tests/secure-stale-backup.test.ts",
  "scripts/tests/secure-key-copy-revert.test.ts",
  "scripts/tests/key-file-signing.test.ts",
  "scripts/tests/key-backups.test.ts",
  "scripts/tests/secure-rekey-staged.test.ts",
  "scripts/tests/secure-rekey-waits.test.ts",
  "scripts/tests/secure-tree.test.ts",
  "scripts/tests/secure-idle.test.ts",
  "scripts/tests/secure-history.test.ts",
  "scripts/tests/secure-header-patch.test.ts",
  "scripts/tests/secure-note-state.test.ts",
  "scripts/tests/secure-help.test.ts",
  "scripts/tests/secure-file.test.ts",
  "scripts/tests/secure-web-pictures.test.ts",
  "scripts/tests/secure-snapshot-scrub.test.ts",
  "scripts/tests/secure-tags.test.ts",
  "scripts/tests/secure-leftovers.test.ts",
  "scripts/tests/secure-own-password.test.ts",
  "scripts/tests/secure-key-replace.test.ts",
  "scripts/tests/secure-rekey.test.ts",
  "scripts/tests/secure-old-copy.test.ts",
  "scripts/tests/unlock-saved-choice.test.ts",
  "scripts/tests/locked-group.test.ts",
  "scripts/tests/locked-rejoin.test.ts",
  "scripts/tests/split-two-devices.test.ts",
  "scripts/tests/locked-leftovers.test.ts",
  "scripts/tests/secure-convert.test.ts",
  "scripts/tests/secure-convert-same.test.ts",
  "scripts/tests/frontmatter-patch.test.ts",
  "scripts/tests/import-unlock.test.ts",
  "scripts/tests/sp-cli.test.ts",
  "scripts/tests/undo-stack.test.ts",
  "scripts/tests/secure-removal.test.ts",
  "scripts/tests/unlock-races.test.ts",
  "scripts/tests/raw-error-words.test.ts",
  "scripts/tests/paste-all-or-nothing.test.ts",
  "scripts/tests/yaml-scalar.test.ts",
  "scripts/tests/order-sort-merge.test.ts",
  "scripts/tests/structure-lows.test.ts",
  "scripts/tests/paste-lows.test.ts",
  "scripts/tests/snapshot-live-path.test.ts",
  "scripts/tests/linked-from-outside.test.ts",
  "scripts/tests/emphasis-fix.test.ts",
  "scripts/tests/app-import-rerun.test.ts",
  "scripts/tests/stash-claim-ids.test.ts",
  "scripts/tests/bundle-import-lows.test.ts",
  "scripts/tests/text-app-import-lows.test.ts",
  "scripts/tests/import-broken-yaml.test.ts",
  "scripts/tests/okf-concept.test.ts",
  "scripts/tests/export-lows.test.ts",
  "scripts/tests/cosmetic-lows.test.ts",
  "scripts/tests/occurrence-retract.test.ts",
  "scripts/tests/occurrence-twins.test.ts",
  "scripts/tests/inbox-adopt.test.ts",
  "scripts/tests/retick.test.ts",
  "scripts/tests/moved-links.test.ts",
  "scripts/tests/edit-undo.test.ts",
  "scripts/tests/embed-bundle.test.ts",
  "scripts/tests/draft-remap.test.ts",
  "scripts/tests/bulk-due.test.ts",
  "scripts/tests/edit-origin.test.ts",
  "scripts/tests/left-alone.test.ts",
  "scripts/tests/sweep-settle.test.ts",
  "scripts/tests/lock-history.test.ts",
  "scripts/tests/lock-edit-history.test.ts",
  "scripts/tests/history-ids.test.ts",
  "scripts/tests/history-sweep.test.ts",
  "scripts/tests/readable-list.test.ts",
  "scripts/tests/locked-replies.test.ts",
  "scripts/tests/locked-links.test.ts",
  "scripts/tests/undo-ids.test.ts",
  "scripts/tests/slug-rename.test.ts",
  "scripts/tests/vault-versions.test.ts",
  "scripts/tests/author-registry.test.ts",
  "scripts/tests/author-merge.test.ts",
  "scripts/tests/notices-lows.test.ts",
  "scripts/tests/digit-ids.test.ts",
  "scripts/tests/reimport-attachments.test.ts",
  "scripts/tests/checkbox-start.test.ts",
  "scripts/tests/recurrence-dst.test.ts",
  "scripts/tests/task-next-due-lows.test.ts",
  "scripts/tests/task-reopen-lows.test.ts",
  "scripts/tests/repeat-miss.test.ts",
  "scripts/tests/repeat-children.test.ts",
  "scripts/tests/typed-reading.test.ts",
  "scripts/tests/typed-settings.test.ts",
  "scripts/tests/fm-undo.test.ts",
  "scripts/tests/body-tasks.test.ts",
  "scripts/tests/render-embeds.test.ts",
  "scripts/tests/embed-sources.test.ts",
  "scripts/tests/spoilers.test.ts",
  "scripts/tests/list-rows.test.ts",
  "scripts/tests/list-pick.test.ts",
  "scripts/tests/floating-capture.test.ts",
  "scripts/tests/quick-capture.test.ts",
  "scripts/tests/quick-capture-nest.test.ts",
  "scripts/tests/detail-composer.test.ts",
  "scripts/tests/composer-slow-save.test.ts",
  "scripts/tests/composer-leftovers.test.ts",
  "scripts/tests/composer-window.test.ts",
  "scripts/tests/workbench-slow-save.test.ts",
  "scripts/tests/undo-created.test.ts",
  "scripts/tests/import-undo.test.ts",
  "scripts/tests/move-undo.test.ts",
  "scripts/tests/leftover-keys.test.ts",
  "scripts/tests/fm-split-write.test.ts",
  "scripts/tests/trashable-with-note.test.ts",
  "scripts/tests/attachment-refs.test.ts",
  "scripts/tests/still-readable.test.ts",
  "scripts/tests/embed-note-fm-list.test.ts",
  "scripts/tests/rehome-parent.test.ts",
  "scripts/tests/jd-index-write.test.ts",
  "scripts/tests/lost-identity.test.ts",
  "scripts/tests/adopt-note-id.test.ts",
  "scripts/tests/restore-live-id.test.ts",
  "scripts/tests/tree-twins.test.ts",
  "scripts/tests/locked-stray.test.ts",
  "scripts/tests/locked-along.test.ts",
  "scripts/tests/import-log.test.ts",
  "scripts/tests/lock-records.test.ts",
  "scripts/tests/stash-export-kept.test.ts",
  "scripts/tests/composer-send-lows.test.ts",
  "scripts/tests/composer-saves-lows.test.ts",
  "scripts/tests/composer-typing-lows.test.ts",
  "scripts/tests/composer-paste-dates-lows.test.ts",
  "scripts/tests/composer-rest-lows.test.ts",
  "scripts/tests/import-turns-secure.test.ts",
  "scripts/tests/secure-plain-files.test.ts",
  "scripts/tests/secure-import.test.ts",
  "scripts/tests/link-log.test.ts",
  "scripts/tests/live-note.test.ts",
  "scripts/tests/import-ids.test.ts",
  "scripts/tests/import-own-files.test.ts",
  "scripts/tests/folder-placement.test.ts",
  "scripts/tests/save-retry.test.ts",
  "scripts/tests/settings-backup.test.ts",
  "scripts/tests/quiet-quit.test.ts",
  "scripts/tests/live-list.test.ts",
  "scripts/tests/stashpad-notes.test.ts",
];

let passed = 0;
export function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  passed++;
}
export function eq(a, b, msg) {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error(`ASSERT FAILED: ${msg}\n  expected ${B}\n  got      ${A}`);
  passed++;
}

// 0.648.0: `node scripts/tests/run.mjs <file.test.ts> …` runs just those.
const only = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), "sp-tests-"));
for (const entry of only.length ? only : ENTRIES) {
  const out = join(dir, entry.replace(/[\/.]/g, "_") + ".mjs");
  // 0.615.0: async build (buildSync can't take plugins; the stub needs one).
  await esbuild.build({
    entryPoints: [entry], bundle: true, format: "esm", platform: "node",
    outfile: out, logLevel: "silent", plugins: [stubs],
    // the test files import { assert, eq } from this runner — keep it external so
    // both sides share the same counter via the injected globals below.
    banner: { js: "globalThis.__assert=(c,m)=>{if(!c)throw new Error('ASSERT FAILED: '+m);globalThis.__passed=(globalThis.__passed||0)+1;};globalThis.__eq=(a,b,m)=>{const A=JSON.stringify(a),B=JSON.stringify(b);if(A!==B)throw new Error('ASSERT FAILED: '+m+'\\n  expected '+B+'\\n  got      '+A);globalThis.__passed=(globalThis.__passed||0)+1;};" },
  });
  await import(pathToFileURL(out));
  console.log(`✓ ${entry}`);
}
console.log(`\nAll tests passed (${globalThis.__passed} assertions).`);
process.exit(0);   // 0.669.2: every test has been awaited; a service's own long timer mustn't keep the run open
