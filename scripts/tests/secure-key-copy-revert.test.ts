// Run via `node scripts/tests/run.mjs`.
// Continuous review, phase 1 round 2, pair (g) confirming round 2 (0.648.10).
// (M) After a Replace key (K1 replaces K0), the synced key copy could go back
// to the old key: another device, offline through the replace, changed its
// password on K0 and its copy won the sync; or a device that took K1 from the
// copy (its hidden `.stashkey` still K0) "repaired" a damaged copy, or made a
// missing one, from that old `.stashkey`. Every other device then stepped
// back to K0 (locked out where K0 was retired), and only the replacing
// device's next start put K1 back. Now the replacing device puts K1 back as
// soon as the old copy lands (reloadFolderKey), and a copy is never made or
// repaired from a `.stashkey` older than the key loaded here.

import { fakeApp } from "./fake-app";
import { EncryptionService } from "../../src/encryption-service";
import { FolderKeystore, KEYFILE_NAME, KEY_COPY_NAME, COPY_STALE_MS, newerKeyFile, type StashKey } from "../../src/folder-keystore";
(globalThis as any).window ??= { setTimeout, clearTimeout };
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const slot = (id: string) => ({ id, label: "Recovery key", wrapped: "d3JhcHBlZA==", createdAt: "2026-01-01T00:00:00Z" });
const K0: StashKey = { v: 1, keyId: "k0aaaaaa", folderPath: "F", slots: [slot("s0")], createdAt: "2026-01-01T00:00:00Z", rev: 5 } as StashKey;
// The offline device's password change on K0: the next revision.
const K0b: StashKey = { ...K0, slots: [slot("s9")], rev: 6, updatedAt: "2026-02-02T00:00:00Z" } as StashKey;
const K1: StashKey = { v: 1, keyId: "k1bbbbbb", folderPath: "F", slots: [slot("s1")], createdAt: "2026-02-01T00:00:00Z", rev: 1, replaces: ["k0aaaaaa"] } as StashKey;
const OTHER: StashKey = { v: 1, keyId: "kzzzzzzz", folderPath: "F", slots: [slot("sz")], createdAt: "2026-03-01T00:00:00Z", rev: 1 } as StashKey;
const J = (k: StashKey) => JSON.stringify(k, null, 2);
const DAMAGED = "{\"v\":1,\"keyId\":\"k1bb";

function keystore(files: Record<string, string>) {
  const f = fakeApp();
  f.mkdirs("F");
  for (const [p, t] of Object.entries(files)) f.putText(p, t);
  let t = 0;
  const ks = new FolderKeystore(f.app, () => t);
  return { f, ks, later: () => { t += COPY_STALE_MS + 1; } };
}
const P = `F/${KEYFILE_NAME}`, C = `F/${KEY_COPY_NAME}`;
const text = (f: ReturnType<typeof fakeApp>, p: string) => (f.files.has(p) ? new TextDecoder().decode(f.files.get(p)!) : null);
const keyIdIn = (f: ReturnType<typeof fakeApp>, p: string) => { try { return JSON.parse(text(f, p) ?? "")?.keyId ?? null; } catch { return null; } };

// ---- ensureCopy with the loaded key: a damaged copy isn't repaired from an older `.stashkey` ----
{
  const { f, ks, later } = keystore({ [P]: J(K0), [C]: DAMAGED, "F/Home.md": "x" });
  eq(await ks.ensureCopy("F", { loaded: K1 }), "waiting", "setup: a damaged copy first waits");
  later();
  eq(await ks.ensureCopy("F", { loaded: K1 }), "skipped", "loaded K1 replaced the hidden K0: the damaged copy isn't repaired from K0");
  eq(text(f, C), DAMAGED, "and the copy is left as it was");
  eq(text(f, P), J(K0), "the hidden file is untouched");
  // Control: without the loaded key (as before), the repair writes K0.
  const c = keystore({ [P]: J(K0), [C]: DAMAGED, "F/Home.md": "x" });
  await c.ks.ensureCopy("F"); c.later();
  eq(await c.ks.ensureCopy("F"), "repaired", "control: without the loaded key it repairs");
  eq(keyIdIn(c.f, C), "k0aaaaaa", "control: with the replaced key K0 (what the fix stops)");
  // Loaded key the same as the hidden file: the repair goes ahead.
  const d = keystore({ [P]: J(K0), [C]: DAMAGED, "F/Home.md": "x" });
  await d.ks.ensureCopy("F", { loaded: K0 }); d.later();
  eq(await d.ks.ensureCopy("F", { loaded: K0 }), "repaired", "loaded = the hidden key: a damaged copy is still repaired");
}

// ---- ensureCopy with the loaded key: a missing copy isn't made from an older `.stashkey` ----
{
  const { f, ks } = keystore({ [P]: J(K0), "F/Home.md": "x" });
  eq(await ks.ensureCopy("F", { loaded: K1 }), "skipped", "loaded K1: no copy is made from the hidden K0");
  eq(f.files.has(C), false, "and there's still no copy");
  const r = keystore({ [P]: J(K0), "F/Home.md": "x" });
  eq(await r.ks.ensureCopy("F", { loaded: K0b }), "skipped", "loaded is a later revision of the same key: no copy from the older one");
  const c = keystore({ [P]: J(K0), "F/Home.md": "x" });
  eq(await c.ks.ensureCopy("F", { loaded: K0 }), "created", "control: loaded = the hidden key, the copy is made");
  eq(keyIdIn(c.f, C), "k0aaaaaa", "control: holding it");
}

// ---- ensureCopy upgradeOnly: only a copy holding a replaced key is written ----
{
  const { f, ks } = keystore({ [P]: J(K1), [C]: J(K0b), "F/Home.md": "x" });
  eq(await ks.ensureCopy("F", { upgradeOnly: true }), "upgraded", "upgradeOnly: a copy holding the replaced K0 is brought forward");
  eq(text(f, C), J(K1), "to the hidden file's exact bytes");
  const a = keystore({ [P]: J(K1), "F/Home.md": "x" });
  eq(await a.ks.ensureCopy("F", { upgradeOnly: true }), "skipped", "upgradeOnly: a missing copy isn't made");
  eq(a.f.files.has(C), false, "upgradeOnly: still none");
  const d = keystore({ [P]: J(K1), [C]: DAMAGED, "F/Home.md": "x" });
  await d.ks.ensureCopy("F"); d.later();
  eq(await d.ks.ensureCopy("F", { upgradeOnly: true }), "skipped", "upgradeOnly: a damaged copy isn't repaired");
  eq(text(d.f, C), DAMAGED, "upgradeOnly: and stays as it was");
  const o = keystore({ [P]: J(K1), [C]: J(OTHER), "F/Home.md": "x" });
  eq(await o.ks.ensureCopy("F", { upgradeOnly: true }), "current", "upgradeOnly: an unrelated key is left alone");
  eq(text(o.f, C), J(OTHER), "upgradeOnly: untouched");
}

// ---- the replacing device puts K1 back as soon as the old copy lands (reloadFolderKey) ----
async function service(files: Record<string, string>) {
  const f = fakeApp();
  f.mkdirs("F");
  for (const [p, t] of Object.entries(files)) f.putText(p, t);
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  return { f, enc };
}
{
  const { f, enc } = await service({ [P]: J(K1), [C]: J(K1), "F/Home.md": "x" });
  eq(enc.folderKeyEntry("F")?.keyId, "k1bbbbbb", "setup: the replacing device has K1 loaded");
  f.putText(C, J(K0b));                 // the offline device's K0 change wins the sync
  await enc.reloadFolderKey("F");       // what the copy's modify event runs
  eq(keyIdIn(f, C), "k1bbbbbb", "the copy holds K1 again, right away");
  eq(text(f, C), text(f, P), "with the hidden file's exact bytes");
  eq(enc.folderKeyEntry("F")?.keyId, "k1bbbbbb", "and K1 stays loaded");
  // Control: a copy holding an UNRELATED key isn't written over.
  f.putText(C, J(OTHER));
  await enc.reloadFolderKey("F");
  eq(text(f, C), J(OTHER), "control: an unrelated key in the copy is left alone");
}

// ---- a device that took K1 from the copy never sends its hidden K0 back out (backfill) ----
{
  const { f, enc } = await service({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" });
  eq(enc.folderKeyEntry("F")?.keyId, "k1bbbbbb", "setup: K1 loaded from the copy (the hidden file still K0)");
  await f.app.vault.adapter.remove(C);   // the copy goes missing (sync, by hand)
  const r = await enc.backfillKeyCopies();
  eq(r.created, 0, "backfill makes no copy from the hidden K0");
  eq(f.files.has(C), false, "and there's still no copy");
  eq(text(f, P), J(K0), "the hidden file is untouched");
}

// ======== Confirming round 3 (g), 0.648.12 ========
// One root cause: a device that takes a newer key (or a newer revision of its
// key) from the copy kept its old hidden `.stashkey`, and every repair path
// then sent that old file back out.

const K1r1: StashKey = { v: 1, keyId: "k1bbbbbb", folderPath: "F", slots: [slot("pw-old")], createdAt: "2026-02-01T00:00:00Z", rev: 1, replaces: ["k0aaaaaa"] } as StashKey;
const K1r3: StashKey = { ...K1r1, slots: [slot("pw-new")], rev: 3, updatedAt: "2026-03-01T00:00:00Z" } as StashKey;
/** As an unlock does (unlockWithLoadedKeyOnce): the loaded key file was opened here (0.669.5: only such a file is put back). */
const markOpened = (enc: any) => { enc.folderKeystore.markOpened(enc.folderKeyFiles.get("F")); };
const slotIn = (f: ReturnType<typeof fakeApp>, p: string) => { try { const j = JSON.parse(text(f, p) ?? ""); return `${j.keyId} rev${j.rev} ${j.slots[0].id}`; } catch { return null; } };

// ---- (M1) the upgrade never sends an older revision of the loaded key ----
// X made K1 (hidden rev1, old password); W's password change (rev3) reached X
// as the copy and is loaded there. Then an offline device's K0 change wins the
// sync as the copy. X must put rev3 back (the key it has loaded), not rev1.
{
  const { f, enc } = await service({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  eq((enc as any).folderKeyFiles.get("F")?.rev, 3, "setup: X has rev3 loaded from the copy");
  markOpened(enc);
  f.putText(C, J(K0b));
  await enc.reloadFolderKey("F");
  eq(slotIn(f, C), "k1bbbbbb rev3 pw-new", "the copy holds rev3 again (the loaded key), not X's rev1");
  eq((enc as any).folderKeyFiles.get("F")?.rev, 3, "and X stays on rev3 (no step back to its hidden rev1)");
  eq(text(f, P), J(K1r1), "X's hidden file is untouched");
  // The device that made the change (hidden rev3) receiving that copy leaves it.
  const w = await service({ [P]: J(K1r3), [C]: J(K1r3), "F/Home.md": "x" });
  w.f.putText(C, text(f, C)!);
  await w.enc.reloadFolderKey("F");
  eq(slotIn(w.f, C), "k1bbbbbb rev3 pw-new", "W keeps that copy as it is");
  // Keystore level: an upgrade with a newer loaded key that didn't replace the copy's key holds back.
  const k = keystore({ [P]: J(K1r1), [C]: J(K0b), "F/Home.md": "x" });
  eq(await k.ks.ensureCopy("F", { upgradeOnly: true, loaded: { ...K1r3, replaces: [] } as StashKey }), "skipped", "a newer loaded revision that doesn't replace the copy's key: held back");
  eq(text(k.f, C), J(K0b), "and the copy is left");
}

// ---- (M2a) a retired key is never sent out as the copy ----
{
  const { f, ks, later } = keystore({ [P]: J(K0), "F/Home.md": "x" });
  const retired = new Set(["k0aaaaaa"]);
  eq(await ks.ensureCopy("F", { retired }), "skipped", "missing copy, `.stashkey` retired here: no copy made");
  eq(f.files.has(C), false, "still none");
  f.putText(C, DAMAGED);
  await ks.ensureCopy("F", { retired }); later();
  eq(await ks.ensureCopy("F", { retired }), "skipped", "damaged copy, `.stashkey` retired here: not repaired");
  eq(text(f, C), DAMAGED, "left as it was");
  const c = keystore({ [P]: J(K0), "F/Home.md": "x" });
  eq(await c.ks.ensureCopy("F", { retired: new Set(["kother00"]) }), "created", "control: another key retired, the copy is made");
  // Service: the device's retired-keys record is read at start.
  const g = fakeApp(); g.mkdirs("F"); g.putText(P, J(K0)); g.putText("F/Home.md", "x");
  const ls: Record<string, unknown> = { "stashpad-retired-keys": ["k0aaaaaa"] };
  (g.app as any).loadLocalStorage = (key: string) => ls[key] ?? null;
  (g.app as any).saveLocalStorage = (key: string, v: unknown) => { ls[key] = v; };
  const enc = new EncryptionService(g.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const r = await enc.backfillKeyCopies();
  eq([r.created, g.files.has(C)], [0, false], "after a restart with the copy missing, the backfill doesn't spread the retired key");
}

// ---- (M2b) after opening a key taken from the copy, the hidden file catches up ----
// Real key files (the real stash crypto): X's hidden file is rev1 (password A),
// the copy rev3 (password B, W's change). Unlocking with B writes rev3 into the
// hidden file, so a restart with the copy gone makes the copy from rev3.
{
  const { encryptStash } = await import("../../src/stash-crypto");
  const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
  const dek = new Uint8Array(32).fill(9);
  const wa = await encryptStash(dek, "password-A-long-enough");
  const wb = await encryptStash(dek, "password-B-long-enough");
  const rslot = (id: string, w: { data: Uint8Array; kdf: any }) => ({ id, label: "Folder password", wrapped: b64(w.data), kdf: w.kdf, createdAt: "2026-01-01T00:00:00Z" });
  const R1 = { v: 1, keyId: "k1bbbbbb", folderPath: "F", slots: [rslot("a", wa)], createdAt: "2026-01-01T00:00:00Z", rev: 1 };
  const R3 = { ...R1, slots: [rslot("b", wb)], rev: 3, updatedAt: "2026-02-01T00:00:00Z" };
  const RJ = (k: object) => JSON.stringify(k, null, 2);
  const x = await service({ [P]: RJ(R1), [C]: RJ(R3), "F/Home.md": "x" });
  eq((x.enc as any).folderKeyFiles.get("F")?.rev, 3, "setup: rev3 loaded from the copy");
  eq(await x.enc.unlockFolder("F", "password-B-long-enough"), true, "setup: it opens with password B");
  {
    // 0.669.6: an older copy with a retired key arrived before the unlock: the unlock puts the opened key back.
    const R0 = { ...R1, keyId: "k0aaaaaa" }, RK = { ...R3, replaces: ["k0aaaaaa"] } as StashKey;
    const ks = keystore({ [C]: RJ(R0), "F/Home.md": "x" });
    eq(await ks.ks.putLoadedBack("F", RK), "skipped", "before the unlock the older copy is left");
    ks.ks.markOpened(RK);
    eq([await ks.ks.putLoadedBack("F", RK), keyIdIn(ks.f, C)], ["upgraded", "k1bbbbbb"], "after it the opened key goes back");
  }
  eq((x.enc as any).folderKeystore.wasOpened((x.enc as any).folderKeyFiles.get("F")), true, "0.669.4: an unlock notes the key file as opened here");
  eq(text(x.f, P), text(x.f, C), "the hidden file now holds rev3, byte for byte the copy");
  await x.f.app.vault.adapter.remove(C);
  const again = await service({ [P]: text(x.f, P)!, "F/Home.md": "x" });
  const r = await again.enc.backfillKeyCopies();
  eq([r.created, JSON.parse(text(again.f, C) ?? "{}").rev], [1, 3], "after a restart with the copy gone, the copy is made from rev3");
  // Controls.
  const same = await service({ [P]: RJ(R3), [C]: RJ(R1), "F/Home.md": "x" });
  eq(await same.enc.unlockFolder("F", "password-B-long-enough"), true, "control setup: rev3 loaded from the hidden file opens");
  eq(text(same.f, P), RJ(R3), "control: a key loaded from the hidden file leaves it as it was");
  const only = await service({ [C]: RJ(R3), "F/Home.md": "x" });
  eq(await only.enc.unlockFolder("F", "password-B-long-enough"), true, "control setup: a device with only the copy opens it");
  eq(only.f.files.has(P), false, "control: and no hidden file is made there");
  const wrongPw = await service({ [P]: RJ(R1), [C]: RJ(R3), "F/Home.md": "x" });
  eq(await wrongPw.enc.unlockFolder("F", "password-A-long-enough"), false, "control setup: password A doesn't open rev3");
  eq(text(wrongPw.f, P), RJ(R1), "control: a failed unlock changes nothing");
}

// ---- catchUpHidden at the keystore level ----
{
  const a = keystore({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" });
  eq(await a.ks.catchUpHidden("F", K1), "updated", "a key that replaced the hidden one: the hidden file takes the copy");
  eq(text(a.f, P), J(K1), "byte for byte");
  const b = keystore({ [P]: J(K0), [C]: J(OTHER), "F/Home.md": "x" });
  eq(await b.ks.catchUpHidden("F", K1), "skipped", "the copy no longer holds the key opened: nothing written");
  eq(text(b.f, P), J(K0), "hidden file untouched");
  const c = keystore({ [P]: J(OTHER), [C]: J(K1), "F/Home.md": "x" });
  eq(await c.ks.catchUpHidden("F", K1), "current", "an unrelated hidden key isn't replaced");
  eq(text(c.f, P), J(OTHER), "untouched");
  const d = keystore({ [P]: J(K1), [C]: J(K1), "F/Home.md": "x" });
  eq(await d.ks.catchUpHidden("F", K1), "current", "already the same: nothing to do");
  const e = keystore({ [P]: J(K0), [C]: J({ ...K1, slots: [slot("swapped")] } as StashKey), "F/Home.md": "x" });
  eq(await e.ks.catchUpHidden("F", K1), "skipped", "the copy holds the same key id and revision with other slots: nothing written");
}

// ======== Confirming round 4 (g), 0.648.14 ========
// (M1) A device that took K1 from the copy (its `.stashkey` still K0) stepped
// back to K0 when an offline device's K0 change won the sync, and nobody but a
// `.stashkey` holding K1 ever put K1 back: locked out where K0 was retired.
// (M2) An older revision of the same key in the copy was never brought
// forward: every copy-only device kept the older password for good.

const withRetired = async (files: Record<string, string>, retired: string[]) => {
  const f = fakeApp(); f.mkdirs("F");
  for (const [p, t] of Object.entries(files)) f.putText(p, t);
  const ls: Record<string, unknown> = { "stashpad-retired-keys": retired };
  (f.app as any).loadLocalStorage = (key: string) => ls[key] ?? null;
  (f.app as any).saveLocalStorage = (key: string, v: unknown) => { ls[key] = v; };
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  return { f, enc };
};
const K0r9: StashKey = { ...K0, slots: [slot("s-offline")], rev: 9, updatedAt: "2026-02-10T00:00:00Z" } as StashKey;
const K1r2c: StashKey = { ...K1r1, slots: [slot("pw-C")], rev: 2, updatedAt: "2026-03-05T00:00:00Z" } as StashKey;

// ---- newerKeyFile ----
eq([newerKeyFile(K1, K0), newerKeyFile(K0, K1), newerKeyFile(K1r3, K1r1), newerKeyFile(K1r1, K1r3), newerKeyFile(K1r1, K1r1), newerKeyFile(OTHER, K0)],
  [true, false, true, false, false, false], "newerKeyFile: a replacing key, or a strictly higher revision of the same key");

// ---- (M2) ensureCopy brings an older revision forward ----
{
  const a = keystore({ [P]: J(K1r3), [C]: J(K1r1), "F/Home.md": "x" });
  eq(await a.ks.ensureCopy("F"), "upgraded", "a copy at an older revision of the same key: brought forward");
  eq(text(a.f, C), J(K1r3), "to `.stashkey`'s revision");
  const b = keystore({ [P]: J(K1r3), [C]: J(K1r1), "F/Home.md": "x" });
  eq(await b.ks.ensureCopy("F", { upgradeOnly: true }), "upgraded", "with upgradeOnly too");
  const c = keystore({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  eq(await c.ks.ensureCopy("F"), "current", "control: a copy at a HIGHER revision is left");
  eq(text(c.f, C), J(K1r3), "control: untouched");
  const tie = keystore({ [P]: J(K1r1), [C]: J({ ...K1r1, slots: [slot("same-rev-other")] } as StashKey), "F/Home.md": "x" });
  eq(await tie.ks.ensureCopy("F"), "current", "control: the same revision (two offline changes) is left to the tie-break");
  const behind = keystore({ [P]: J(K1r2c), [C]: J(K1r1), "F/Home.md": "x" });
  eq(await behind.ks.ensureCopy("F", { loaded: K1r3 }), "skipped", "0.669.5: a loaded revision never opened here: nothing goes out");
  behind.ks.markOpened(K1r3);
  eq(await behind.ks.ensureCopy("F", { loaded: K1r3 }), "upgraded", "`.stashkey` behind the loaded revision: the loaded one goes back");
  eq(text(behind.f, C), J(K1r3), "rev3, not the hidden rev2");
  const held = keystore({ [P]: J(K1r3), [C]: J(K1r1), "F/Home.md": "x" });
  eq(await held.ks.ensureCopy("F", { retired: new Set(["k1bbbbbb"]) }), "skipped", "a retired key never goes out, at any revision");
  eq(text(held.f, C), J(K1r1), "left");
}
// The reviewer's scenario through the service: W holds rev3 in both files.
for (const [label, older] of [["a stale rev1 made the copy", K1r1], ["an offline rev2 won the sync", K1r2c]] as const) {
  const w = await service({ [P]: J(K1r3), [C]: J(K1r3), "F/Home.md": "x" });
  w.f.putText(C, J(older));
  await w.enc.reloadFolderKey("F");
  eq(slotIn(w.f, C), "k1bbbbbb rev3 pw-new", `${label}: W puts rev3 back as the copy`);
  eq((w.enc as any).folderKeyFiles.get("F")?.rev, 3, `${label}: and stays on rev3`);
  const copyOnly = await service({ [C]: text(w.f, C)!, "F/Home.md": "x" });
  eq((copyOnly.enc as any).folderKeyFiles.get("F")?.slots?.[0]?.id, "pw-new", `${label}: a device with only the copy gets the new password`);
}

// ---- (M1) a device that took K1 from the copy, K0 retired there ----
{
  const a = await withRetired({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" }, ["k0aaaaaa"]);
  eq(a.enc.folderKeyEntry("F")?.keyId, "k1bbbbbb", "setup: K1 loaded from the copy");
  markOpened(a.enc);
  a.f.putText(C, J(K0r9));                      // an offline device's K0 change wins the sync
  await a.enc.reloadFolderKey("F");
  eq(keyIdIn(a.f, C), "k1bbbbbb", "K0 retired here: K1 goes back as the copy");
  eq(a.enc.folderKeyEntry("F")?.keyId, "k1bbbbbb", "and K1 stays loaded");
  eq(text(a.f, P), J(K0), "the hidden file is untouched");
  // Control: K0 not retired (K1 never opened here): stepping back stays the way out.
  const b = await service({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" });
  b.f.putText(C, J(K0r9));
  await b.enc.reloadFolderKey("F");
  eq([b.enc.folderKeyEntry("F")?.keyId, keyIdIn(b.f, C)], ["k0aaaaaa", "k0aaaaaa"], "control: a replacing key never opened here: steps back, the copy left");
}
{
  // Never back to a retired key, even when the copy can't be written.
  const a = await withRetired({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" }, ["k0aaaaaa"]);
  markOpened(a.enc);
  a.f.putText(C, J(K0r9));
  const ks = (a.enc as any).folderKeystore;
  const real = ks.putLoadedBack.bind(ks);
  ks.putLoadedBack = async () => "skipped";
  await a.enc.reloadFolderKey("F");
  ks.putLoadedBack = real;
  eq(a.enc.folderKeyEntry("F")?.keyId, "k1bbbbbb", "the copy not put back: still never back to the retired K0");
  // Nor through the whole-vault walk.
  await a.enc.refreshStashKeyIndex();
  await a.enc.whenKeysReady();
  eq(a.enc.folderKeyEntry("F")?.keyId, "k1bbbbbb", "a re-walk reading K0 keeps K1 too");
  // Control: K0 not retired, the walk steps back (the disk is the truth).
  const b = await service({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" });
  b.f.putText(C, J(K0r9));
  await b.enc.refreshStashKeyIndex();
  await b.enc.whenKeysReady();
  eq(b.enc.folderKeyEntry("F")?.keyId, "k0aaaaaa", "control: not retired, the re-walk takes K0");
}
{
  // The same key, from the copy: hidden rev1, rev3 loaded from the copy, then an offline rev2 wins.
  const a = await service({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  eq((a.enc as any).folderKeyFiles.get("F")?.rev, 3, "setup: rev3 loaded from the copy");
  markOpened(a.enc);
  a.f.putText(C, J(K1r2c));
  await a.enc.reloadFolderKey("F");
  eq(slotIn(a.f, C), "k1bbbbbb rev3 pw-new", "rev3 goes back as the copy (the copy held it before)");
  eq((a.enc as any).folderKeyFiles.get("F")?.rev, 3, "and rev3 stays loaded");
}

// ---- putLoadedBack's own rules ----
{
  const a = keystore({ [P]: J(K0), [C]: J(K0r9), "F/Home.md": "x" });
  eq([await a.ks.putLoadedBack("F", K1), text(a.f, C)], ["skipped", J(K0r9)], "0.669.5: never opened here: the copy is left");
  a.ks.markOpened(K1);
  eq(await a.ks.putLoadedBack("F", K1), "upgraded", "a loaded key that replaced the copy's: written");
  eq(text(a.f, C), J(K1), "byte for byte the loaded key's file");
  const b = keystore({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" });
  b.ks.markOpened(K1);
  eq(await b.ks.putLoadedBack("F", K1), "skipped", "the copy already holds it: nothing written");
  const c = keystore({ [P]: J(K1r3), [C]: J(K1r1), "F/Home.md": "x" });
  c.ks.markOpened({ ...K1r1, rev: 2 } as StashKey);
  eq(await c.ks.putLoadedBack("F", { ...K1r1, rev: 2 } as StashKey), "skipped", "`.stashkey` newer than the loaded key: left to ensureCopy");
  const d = keystore({ [P]: J(K0), [C]: J(K0r9), "F/Home.md": "x" });
  d.ks.markOpened(K1);
  eq(await d.ks.putLoadedBack("F", K1, new Set(["k1bbbbbb"])), "skipped", "a retired loaded key never goes out");
  const e = keystore({ [P]: J(K0), [C]: J(OTHER), "F/Home.md": "x" });
  e.ks.markOpened(K1);
  eq(await e.ks.putLoadedBack("F", K1), "skipped", "an unrelated copy is left");
  const g = keystore({ [P]: J(K0), "F/Home.md": "x" });
  g.ks.markOpened(K1);
  eq(await g.ks.putLoadedBack("F", K1), "skipped", "no copy: nothing made");
}

// ---- Live test of 0.648.14: stale reads racing the put-back ----
{
  // Two reloads at once (the copy's modify event and another): both read the
  // older copy; one puts rev3 back, the other must not publish its stale rev2.
  const a = await service({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  markOpened(a.enc);
  a.f.putText(C, J(K1r2c));
  await Promise.all([a.enc.reloadFolderKey("F"), a.enc.reloadFolderKey("F"), a.enc.reloadFolderKey("F")]);
  eq(slotIn(a.f, C), "k1bbbbbb rev3 pw-new", "concurrent reloads: rev3 back as the copy");
  eq((a.enc as any).folderKeyFiles.get("F")?.rev, 3, "concurrent reloads: rev3 stays loaded");
}
{
  // The whole-vault walk reads the older copy and nothing reloads first.
  const a = await service({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  markOpened(a.enc);
  a.f.putText(C, J(K1r2c));
  await a.enc.refreshStashKeyIndex();
  await a.enc.whenKeysReady();
  eq(slotIn(a.f, C), "k1bbbbbb rev3 pw-new", "a walk reading the older copy: rev3 goes back as the copy");
  eq((a.enc as any).folderKeyFiles.get("F")?.rev, 3, "and rev3 stays loaded");
  // Control (0.633.0 review round 2): the copy gone and `.stashkey` older: the walk's step back is taken.
  const b = await service({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  b.f.files.delete(C);
  await b.enc.refreshStashKeyIndex();
  await b.enc.whenKeysReady();
  eq((b.enc as any).folderKeyFiles.get("F")?.rev, 1, "control: copy gone, the walk takes `.stashkey`'s rev1");
}

// ---- 0.669.2 (review lows, secure folders phase 1) ----
{
  // The loaded rev3 can't be written back as the copy: no step back; the next reload does it.
  const a = await service({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  markOpened(a.enc);
  a.f.putText(C, J(K1r2c));
  const ks = (a.enc as any).folderKeystore, real = ks.writeCopy.bind(ks);
  ks.writeCopy = async () => false;
  await a.enc.reloadFolderKey("F");
  eq((a.enc as any).folderKeyFiles.get("F")?.rev, 3, "the write fails: rev3 stays loaded");
  ks.writeCopy = real;
  await a.enc.reloadFolderKey("F");
  eq(slotIn(a.f, C), "k1bbbbbb rev3 pw-new", "and goes back as the copy on the next reload");
}
{
  // The copy comes back at `.stashkey`'s own older revision.
  const a = await service({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  a.f.putText(C, J(K1r1));
  markOpened(a.enc);
  await a.enc.reloadFolderKey("F");
  eq([slotIn(a.f, C), (a.enc as any).folderKeyFiles.get("F")?.rev], ["k1bbbbbb rev3 pw-new", 3], "both files at rev1, rev3 opened here: it goes back, and stays loaded");
  // 0.669.4 (blind review): a key file that only arrived, never opened here, and the good one put back.
  const b = await service({ [P]: J(K1r1), [C]: J({ ...K1r1, slots: [slot("planted")], rev: 99 } as StashKey), "F/Home.md": "x" });
  b.f.putText(C, J(K1r1));
  await b.enc.reloadFolderKey("F");
  eq([slotIn(b.f, C), (b.enc as any).folderKeyFiles.get("F")?.rev], ["k1bbbbbb rev1 pw-old", 1], "never opened here: the restored copy stays, and is what's loaded");
}
{
  // 0.669.5 (second review): a device with only the copy; a bad rev99 arrives, the good copy is put back.
  const a = await service({ [C]: J({ ...K1r1, slots: [slot("planted")], rev: 99 } as StashKey), "F/Home.md": "x" });
  a.f.putText(C, J(K1r1));
  await a.enc.reloadFolderKey("F");
  eq([slotIn(a.f, C), (a.enc as any).folderKeyFiles.get("F")?.rev], ["k1bbbbbb rev1 pw-old", 1], "only the copy, never opened here: the restored one stays");
}
for (const reloaded of [true, false]) {
  // 0.669.5: a key made on this device counts as opened: both files put back to the old key.
  const a = await withRetired({ [P]: J(K0), [C]: J(K0), "F/Home.md": "x" }, ["k0aaaaaa"]);
  (a.enc as any).rememberKeyFolder("F", await (a.enc as any).folderKeystore.write("F", K1));   // as Replace key does
  if (reloaded) await a.enc.reloadFolderKey("F");          // the write's own file event
  a.f.putText(P, J(K0)); a.f.putText(C, J(K0));
  await a.enc.reloadFolderKey("F");
  eq([keyIdIn(a.f, C), a.enc.folderKeyEntry("F")?.keyId], ["k1bbbbbb", "k1bbbbbb"], `a replaced key made here goes back as the copy (${reloaded ? "after" : "before"} its file event)`);
}
for (const reloaded of [true, false]) {
  // The same for a password change made here.
  const a = await service({ [P]: J(K1r1), [C]: J(K1r1), "F/Home.md": "x" });
  (a.enc as any).rememberKeyFolder("F", await (a.enc as any).folderKeystore.write("F", { ...K1r1, slots: [slot("pw-new")] }));   // as changeFolderPassword does
  eq(J((a.enc as any).folderKeyFiles.get("F")), text(a.f, P), "0.669.6: what's loaded is the file as written");
  const made = (a.enc as any).folderKeyFiles.get("F").rev as number;   // 0.683.0: numbered by the clock
  assert(made > 1, "a new key file is numbered above the one it was built on");
  if (reloaded) await a.enc.reloadFolderKey("F");
  a.f.putText(P, J(K1r1)); a.f.putText(C, J(K1r1));
  await a.enc.reloadFolderKey("F");
  eq([slotIn(a.f, C), (a.enc as any).folderKeyFiles.get("F")?.rev], [`k1bbbbbb rev${made} pw-new`, made], `both files back to the old password: the new one, made here, goes back (${reloaded ? "after" : "before"} its file event)`);
}
for (const again of [K1r3, K1r2c]) {
  // 0.669.4: the copy fails to read at first, then reads: rev2 is older than the loaded rev3.
  const a = await service({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  markOpened(a.enc);
  a.f.putText(C, J(again));
  const ad = (a.f.app as any).vault.adapter, read = ad.read, ks = (a.enc as any).folderKeystore, state = ks.copyState.bind(ks);
  ad.read = async (p: string) => { if (p === C) throw new Error("EBUSY"); return read.call(ad, p); };
  ks.copyState = async (p: string) => { ad.read = read; return state(p); };
  await a.enc.reloadFolderKey("F");
  eq([slotIn(a.f, C), (a.enc as any).folderKeyFiles.get("F")?.rev], ["k1bbbbbb rev3 pw-new", 3], `the second look reads rev${again.rev}: rev3 stays, in the copy too`);
}
{
  // 0.669.4: K0 retired because K1 was opened; K2 says it replaced both, and never was.
  const K2 = { ...K1r1, keyId: "k2cccccc", slots: [slot("planted")], replaces: ["k0aaaaaa", "k1bbbbbb"] } as StashKey;
  const a = await withRetired({ [P]: J(K0), [C]: J(K2), "F/Home.md": "x" }, ["k0aaaaaa"]);
  a.f.files.delete(C);
  await a.enc.reloadFolderKey("F"); await a.enc.backfillKeyCopies();
  eq(keyIdIn(a.f, C), null, "a replacing key never opened here isn't written as the copy");
}
{
  // The copy fails to read twice, then reads (the loaded key) on the later look.
  const a = await service({ [P]: J(K1r1), [C]: J(K1r3), "F/Home.md": "x" });
  const ad = (a.f.app as any).vault.adapter, read = ad.read; let fails = 0;
  const ks = (a.enc as any).folderKeystore, state = ks.copyState.bind(ks);
  ad.read = async (p: string) => { if (p === C) { fails++; throw new Error("EBUSY"); } return read.call(ad, p); };
  ks.copyState = async (p: string) => { ad.read = read; return state(p); };
  await a.enc.reloadFolderKey("F");
  eq([fails > 0, (a.enc as any).folderKeyFiles.get("F")?.rev], [true, 3], "a copy that reads on the second look is judged: rev3 stays");
}
for (const opened of [true, false]) {
  // K1 only ever in the copy, and the copy is deleted.
  const a = opened ? await withRetired({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" }, ["k0aaaaaa"]) : await service({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" });
  if (opened) markOpened(a.enc);
  a.f.files.delete(C);
  await a.enc.reloadFolderKey("F");
  eq([(a.enc as any).copyRecheckTimer !== null, a.enc.folderKeyEntry("F")?.keyId], opened ? [true, "k1bbbbbb"] : [false, "k0aaaaaa"], opened ? "K1 opened here: kept, and a later look is planned" : "never opened here: steps back, as before");
  await a.enc.backfillKeyCopies();                        // that later look
  eq(keyIdIn(a.f, C), opened ? "k1bbbbbb" : "k0aaaaaa", opened ? "which writes K1 as the copy again" : "nothing of K1 comes back");
  if (!opened) continue;
  const gone = await withRetired({ [P]: J(K0), [C]: J(K1), "F/Home.md": "x" }, ["k0aaaaaa"]);
  markOpened(gone.enc);
  gone.f.files.delete(C); gone.f.files.delete("F/Home.md");
  await gone.enc.reloadFolderKey("F"); await gone.enc.backfillKeyCopies();
  eq(keyIdIn(gone.f, C), null, "not in a folder that was removed meanwhile");
}
