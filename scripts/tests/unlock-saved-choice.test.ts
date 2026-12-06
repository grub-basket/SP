// Run via `node scripts/tests/run.mjs`.
// 0.634.1: "this device already has it saved" in the unlock window. Which
// keychain ids "Forget it on this device" removes (src/recovery-key.ts
// folderSecretIdBelongs) and the window's words (src/unlock-saved-choice.ts):
// they must stress that copies may remain elsewhere (user, 2026-12-02).
import { folderSecretIdBelongs, folderKeychainId, isLockableIdOrBackup } from "../../src/recovery-key";
import { unlockSavedChoice } from "../../src/unlock-saved-choice";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

// ---- secure folder ids ----
{
  const kc = folderKeychainId("My Folder", "K7M2QPXY", "abc123");     // sp-my-folder-abc123-k7m2qp
  eq(kc, "sp-my-folder-abc123-k7m2qp", "fixture id shape");
  const S = { secure: true, recoveryKey: false };
  const SR = { secure: true, recoveryKey: true };
  const yes = (id: string, o = S) => assert(folderSecretIdBelongs(id, kc, o), `belongs: ${id}`);
  const no = (id: string, o = S) => assert(!folderSecretIdBelongs(id, kc, o), `doesn't belong: ${id}`);
  yes(kc);
  yes(`${kc}-rmiq4x2ab`);                                    // parked backup (parkThenSet stamp)
  yes(`${kc}-d-ab12cd34`);                                   // legacy deprecated copy
  no(`${kc}-rk`); yes(`${kc}-rk`, SR);                       // recovery key: only when asked for
  no(`${kc}-rk-rmiq4x2ab`); yes(`${kc}-rk-rmiq4x2ab`, SR);   // its parked backup
  yes("sp-old-name-abc123-k7m2qp");                          // the same key under an old folder name
  yes("sp-old-name-abc123-k7m2qp-rmiq4x2ab");
  yes("sp-old-name-abc123-k7m2qp-rk", SR);
  yes("sp-abc123-k7m2qp");                                   // a name with no a-z/0-9 cleans to nothing
  no("sp-my-folder-abc123-zzzzzz");                          // another secure folder's key
  no("sp-my-folder-xyz999-k7m2qp");                          // the same key id prefix in another vault
  no(`${kc}x`);
  no(`${kc}-r`);                                             // not a parked id
  no(`${kc}-r9-extra`);
  no(`x${kc}`);
  no("");
  assert(!folderSecretIdBelongs(undefined as unknown as string, kc, S), "not a string → no, no throw");
  assert(!folderSecretIdBelongs(kc, "", S), "no current id → nothing belongs");
}

// ---- secure, key id starting with "r" (blind review: misread as a parked stamp) ----
{
  const kc = folderKeychainId("My Folder", "RX7K2MQP", "abc123");     // sp-my-folder-abc123-rx7k2m
  eq(kc, "sp-my-folder-abc123-rx7k2m", "fixture id shape");
  const S = { secure: true, recoveryKey: true };
  assert(folderSecretIdBelongs(kc, kc, S), "its own entry");
  assert(folderSecretIdBelongs("sp-old-name-abc123-rx7k2m", kc, S), "old name, key id starting with r");
  assert(folderSecretIdBelongs("sp-abc123-rx7k2m", kc, S), "empty path, key id starting with r");
  assert(folderSecretIdBelongs("sp-old-name-abc123-rx7k2m-rmiq4x2ab", kc, S), "its parked backup");
  assert(folderSecretIdBelongs("sp-old-name-abc123-rx7k2m-rk", kc, S), "its recovery key");
  assert(folderSecretIdBelongs("sp-old-name-abc123-rx7k2m-rk-rmiq4x2ab", kc, S), "its recovery key's parked backup");
}

// ---- ordinary (lockable) folder ids ----
{
  const kc = folderKeychainId("Notes", "AB12CDEF");             // sp-notes-AB12CD
  const O = { secure: false, recoveryKey: true };
  assert(folderSecretIdBelongs(kc, kc, O), "its own entry");
  assert(folderSecretIdBelongs(`${kc}-rmiq4x2ab`, kc, O), "its parked backup");
  assert(folderSecretIdBelongs(`${kc}-d-ab12cd34`, kc, O), "a legacy deprecated copy");
  assert(folderSecretIdBelongs(`${kc}-d-ab12cd34-rmiq4x2ab`, kc, O), "a parked copy of the legacy copy");
  assert(!folderSecretIdBelongs(`${kc}-rk`, kc, O), "no recovery-key entry for an ordinary folder");
  assert(folderSecretIdBelongs("sp-other-AB12CD", kc, O), "its entry under an old folder name (blind review)");
  assert(folderSecretIdBelongs("sp-other-AB12CD-rmiq4x2ab", kc, O), "and that entry's parked backup");
  assert(!folderSecretIdBelongs("sp-other-ZZ12CD", kc, O), "another key");
  // A folder that cleans to "notes-abcdef" with a key starting "r": its own
  // entry `sp-notes-abcdef-r23456` is NOT a parked copy of "Notes" (abcdef).
  const kc2 = folderKeychainId("Notes", "ABCDEFGH");           // sp-notes-ABCDEF
  assert(!folderSecretIdBelongs("sp-notes-abcdef-r23456", "sp-notes-abcdef", O), "a 6-character key segment is never a parked stamp");
  assert(!folderSecretIdBelongs("sp-notes-ABCDEF-r23456", kc2, O), "same, with the real id shape");
  // Review round 2: a legacy copy whose 8-character slot id starts with "r"
  // isn't a parked stamp; another folder named "<key6> d" isn't a legacy copy.
  assert(folderSecretIdBelongs("sp-notes-abcdef-d-r2345678", "sp-notes-abcdef", O), "legacy copy, slot id starting with r");
  assert(folderSecretIdBelongs("sp-notes-abcdef-d-r2345678-rmiq4x2ab", "sp-notes-abcdef", O), "its parked copy");
  assert(!folderSecretIdBelongs("sp-abcdef-d-qwerty", "sp-notes-abcdef", O), "a folder named \"abcdef d\" with key qwerty isn't Notes' legacy copy");
  assert(!folderSecretIdBelongs("sp-notes-abcdef-d-short", "sp-notes-abcdef", O), "a legacy slot id is exactly 8 characters");
  const legacy = "stashpad-vault-encryption-f-AB12CDEF";
  assert(folderSecretIdBelongs(legacy, legacy, O) && folderSecretIdBelongs(`${legacy}-rmiq4x2ab`, legacy, O), "a legacy id and its parked copy");
  assert(!folderSecretIdBelongs("sp-notes-AB12CD", legacy, O), "a legacy id has no name part: no old-name matches");
}

// ---- the window's words ----
{
  const o = unlockSavedChoice(false, "F", {});
  for (const [what, re] of [["backups", /backups/], ["other devices", /another device/], ["copies of the vault", /copies of this vault/], ["may not remove every copy", /may not remove every copy/]] as const) {
    assert(re.test(o.forgetNote), `ordinary note mentions ${what}`);
  }
  eq(o.forgetBlocked, null, "ordinary: Forget never blocked");
  assert(!/recovery key/.test(o.forgetNote), "ordinary note doesn't talk about a recovery key");

  const marker = { keyId: "K1" };
  const pending = unlockSavedChoice(true, "S", { S: { secure: marker } as any });
  assert(!!pending.forgetBlocked && /not saved yet/.test(pending.forgetBlocked), "secure, key not saved yet: Forget blocked, says why");
  const saved = unlockSavedChoice(true, "S", { S: { secure: { keyId: "K1", keySaved: { keyId: "K1" } } } as any });
  eq(saved.forgetBlocked, null, "secure, key saved: Forget allowed");
  assert(/recovery key/.test(saved.forgetNote) && /Show recovery key/.test(saved.forgetNote), "secure note says the recovery key goes and Show stops working");
  assert(/may not remove every copy/.test(saved.forgetNote), "secure note stresses copies may remain");
  // 0.635.0: after Replace key the marker still names the first key (K1);
  // the line decides which key's recovery key the reminder is about.
  const afterReplace = { S: { secure: { keyId: "K1", keySaved: { keyId: "K2", how: "checked", at: "t" } } } as any };
  eq(unlockSavedChoice(true, "S", afterReplace, ["K2", "K1"]).forgetBlocked, null, "new key's recovery key saved → Forget allowed (line given)");
  const oldSaved = { S: { secure: { keyId: "K1", keySaved: { keyId: "K1", how: "checked", at: "t" } } } as any };
  assert(unlockSavedChoice(true, "S", oldSaved, ["K2", "K1"]).forgetBlocked !== null, "only the OLD key's recovery key saved → Forget blocked (the new one may exist only here)");
  const noMarker = unlockSavedChoice(true, "S", {});
  eq(noMarker.forgetBlocked, null, "no marker: nothing pending");
  // 0.639.0: a converted secure folder with no recovery key is worded like an
  // ordinary folder, and never blocked (there's no recovery key to lose).
  // 0.639.0 (review round 64): a device that holds no recovery key can't hold its only copy.
  eq(unlockSavedChoice(true, "S", { S: { secure: marker } as any }, null, false, false).forgetBlocked, null, "reminder on but no recovery key on this device → Forget allowed");
  assert(unlockSavedChoice(true, "S", { S: { secure: marker } as any }, null, false, true).forgetBlocked !== null, "reminder on and a recovery key here → Forget still blocked");
  const conv = unlockSavedChoice(true, "S", { S: { secure: marker } as any }, ["K1"], true);
  eq(conv.forgetBlocked, null, "no recovery key: Forget never blocked, even with the marker pending");
  assert(!/recovery key/.test(conv.forgetNote + conv.heading), "no recovery key: the words don't mention one");
  assert(/may not remove every copy/.test(conv.forgetNote), "no recovery key: still stresses copies may remain");
}

// ---- 0.639.0: a converted folder's lockable-style name, exactly ----
{
  const lock = folderKeychainId("Journal", "ABC123XY");          // sp-journal-ABC123
  const assert2 = (c: boolean, m: string) => assert(c, m);
  assert2(isLockableIdOrBackup(lock, lock), "the name itself");
  assert2(isLockableIdOrBackup(`${lock}-rmiq4x2ab`, lock), "its parked backup");
  assert2(isLockableIdOrBackup(`${lock}-d-ab12cd34`, lock), "a legacy copy");
  assert2(isLockableIdOrBackup(`${lock}-d-ab12cd34-rmiq4x2ab`, lock), "a parked legacy copy");
  assert2(!isLockableIdOrBackup("sp-journal-05t5t6-ABC123", lock), "NOT another vault's secure-style entry for the same key (round 19)");
  assert2(!isLockableIdOrBackup("sp-other-ABC123", lock), "not the same key under another folder name");
  assert2(!isLockableIdOrBackup(`${lock}-rk`, lock), "not a recovery-key entry");
  assert2(!isLockableIdOrBackup(`${lock}x`, lock), "not a longer name");
  assert2(!isLockableIdOrBackup(undefined as unknown as string, lock), "not a string → no, no throw");
  // The old-name rule this replaces matched the other vault's entry:
  assert2(folderSecretIdBelongs("sp-journal-05t5t6-ABC123", lock, { secure: false, recoveryKey: false }), "(the key6-only rule does match it: why it isn't used here)");
}
