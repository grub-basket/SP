/** Turning saved key bindings into the full map. Own module so it can be tested. */
import type { CommandBindingMap, CommandMeta } from "./settings";

type BindingMeta = Pick<CommandMeta, "id" | "defaultPrimary" | "defaultSecondary" | "defaultUseBoth">;

/** 0.170.2: "E" went from "Open in Obsidian editor" to the in-app editor (edit);
 *  a saved E for the old one moved off it. 0.653.55: only for keys saved before
 *  `edit` existed. It ran at every start, so choosing E for it never lasted. */
export function moveStaleOpenEditor(data: { bindings?: { edit?: unknown; openEditor?: { primary?: string } }; shortcuts?: { openEditor?: string } } | null | undefined): void {
  if (data?.bindings?.edit !== undefined) return;
  if (data?.shortcuts && data.shortcuts.openEditor === "E") data.shortcuts.openEditor = "Mod+Shift+E";
  if (data?.bindings?.openEditor && data.bindings.openEditor.primary === "E") data.bindings.openEditor.primary = "Mod+Shift+E";
}

/** Build the unified bindings map. Priority: explicit `bindings` from disk
 *  (validated), then migration from legacy `shortcuts` + `mod`, then
 *  the built-in defaults, passed in as `out`. */
export function mergeBindings(
  meta: readonly BindingMeta[],
  out: CommandBindingMap,
  raw: unknown,
  legacyShortcuts?: Record<string, unknown>,
  legacyMod?: Record<string, unknown>,
): CommandBindingMap {
  // Migrate from legacy first; explicit `bindings` from disk wins below.
  // CRITICAL: only overwrite the default with a NON-EMPTY legacy value.
  // An older settings.json that saved split:"" or copyOutline:"" would
  // otherwise blank out our new defaults on every plugin load.
  for (const m of meta) {
    const legacy = legacyShortcuts && typeof legacyShortcuts[m.id] === "string"
      ? legacyShortcuts[m.id] as string
      : (legacyMod && typeof legacyMod[m.id] === "string" ? legacyMod[m.id] as string : null);
    if (legacy != null && legacy !== "") out[m.id].primary = legacy;
  }
  if (raw && typeof raw === "object") {
    // 0.653.59 (review (q) r2 M4): keys of commands this version doesn't know
    // (another device runs a newer one) stay as they are.
    const all = out as Record<string, unknown>;
    for (const [id, v] of Object.entries(raw as Record<string, unknown>)) if (!(id in all) && v && typeof v === "object") all[id] = v;
    for (const m of meta) {
      let r = (raw as Record<string, string | { primary?: unknown; secondary?: unknown; preferRight?: unknown; useBoth?: unknown } | null | undefined>)[m.id];
      // 0.266.1: coerce a BARE STRING binding into the object shape.
      //
      // Found in a real data.json: `move: "Q"` while every other entry was
      // `{primary, secondary, …}`. `matchBinding` destructures `.primary`, so
      // a string yields undefined and the command fires on NOTHING — not the
      // old key, not the new one. It reads as "something hijacked my shortcut"
      // when in fact nothing is listening at all.
      //
      // Skipping it (the previous behaviour) silently reverted the user's
      // choice to the default instead, which is its own quiet wrongness.
      // Coercing keeps what they picked AND makes it work.
      if (typeof r === "string") r = { primary: r, secondary: "", preferRight: false, useBoth: false };
      if (!r || typeof r !== "object") continue;
      out[m.id] = {
        primary: typeof r.primary === "string" ? r.primary : out[m.id].primary,
        secondary: typeof r.secondary === "string" ? r.secondary : "",
        preferRight: !!r.preferRight,
        // 0.73.8: persist `useBoth` across reloads. Missing here meant
        // the settings UI checkbox kept saving the value, but
        // mergeBindings dropped it on the way back in, so reload
        // always reset it to undefined → unchecked.
        useBoth: !!r.useBoth,
      };
    }
  }
  // 0.91.3: one-time upgrade to a NEW default secondary/useBoth (e.g.
  // toggleComplete gaining "X" + both-active). Only applies when the saved
  // binding is the UNTOUCHED old default — same primary, no secondary, not
  // useBoth — so a user who deliberately cleared/changed it is never clobbered.
  // 0.653.55: that went wrong at every start: a second key cleared on purpose
  // looks the same. Keys saved by a build that knows `previewHome` (0.394) have
  // had this upgrade, so it's only for older ones. A default second key added
  // LATER needs its own marker.
  if (raw && typeof raw === "object" && (raw as { previewHome?: unknown }).previewHome !== undefined) return out;
  for (const m of meta) {
    if (!m.defaultSecondary && !m.defaultUseBoth) continue;
    const b = out[m.id];
    if (b.primary === m.defaultPrimary && !b.secondary && !b.useBoth) {
      b.secondary = m.defaultSecondary ?? "";
      b.useBoth = !!m.defaultUseBoth;
    }
  }
  return out;
}
