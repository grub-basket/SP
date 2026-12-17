/** The list in Encryption settings (RL-14). */
import { Setting } from "obsidian";
import type StashpadPlugin from "../main";
import { ConfirmModal } from "../modals";
import { notify } from "../notify";
import type { Found } from "./list";
import type { ReadableItem, ReadableKind } from "./types";

export const READABLE_TITLE = "Readable text that belongs to something encrypted";
export const READABLE_ABOUT = "Text Stashpad found that anyone with the vault can still read, though the note or folder it belongs to is encrypted. Encrypt it or delete it. While there's any, Stashpad says so once each time Obsidian starts.";
/** Of one kind at first; the rest on request. */
const ROWS = 25;

export function renderReadableSection(host: HTMLElement, plugin: StashpadPlugin): void {
  new Setting(host).setName(READABLE_TITLE).setDesc(READABLE_ABOUT).setHeading()
    .addButton((b) => b.setButtonText("Look again").onClick(() => void refresh()));
  const body = host.createDiv({ cls: "stashpad-readable" });
  let busy = false, round = 0;

  const refresh = async (): Promise<void> => {
    const mine = ++round;
    if (!body.childElementCount) body.createEl("p", { cls: "setting-item-description", text: "Looking…" });
    const found = await plugin.readable.look();
    if (mine === round) draw(found);
  };
  const act = async (kind: ReadableKind, items: readonly ReadableItem[], what: "encrypt" | "remove"): Promise<void> => {
    if (busy) return;
    busy = true;
    body.addClass("is-busy");
    const said = new Set<string>(), refused = new Set<string>();   // not asked again for the next one there
    try {
      for (const i of items) {
        if (refused.has(i.where)) continue;
        const r = await plugin.readable.act(kind, i, what);
        if (r) said.add(r); else if (r === "") refused.add(i.where);
      }
    } catch (e) {
      console.warn("[Stashpad] readable content: that didn't work", (e as Error)?.name);
      said.add("That didn't work. What's left is still on the list.");
    } finally { busy = false; body.removeClass("is-busy"); }
    for (const s of said) notify(s, 10_000);
    await refresh();
  };
  const draw = (found: readonly Found[]): void => {
    body.empty();
    const any = found.some((f) => f.items?.length), partial = found.some((f) => f.partial);
    if (!any && !partial) body.createEl("p", { cls: "setting-item-description", text: "Nothing found." });
    if (partial) body.createEl("p", { cls: "setting-item-description", text: "Some places couldn't be looked at just now. Try again in a moment." });
    for (const { kind, items } of found) if (items?.length) drawKind(kind, items);
  };
  const drawKind = (kind: ReadableKind, items: readonly ReadableItem[]): void => {
    const box = body.createDiv({ cls: "stashpad-readable-kind" }), can = items.filter((i) => i.encrypt);
    const head = new Setting(box).setName(kind.heading).setDesc(kind.why);
    if (can.length > 1) head.addButton((b) => b.setButtonText("Encrypt all").onClick(() => void act(kind, can, "encrypt")));
    const rows = (from: number, to: number): void => { for (const i of items.slice(from, to)) row(box, kind, i); };
    rows(0, ROWS);
    if (items.length > ROWS) new Setting(box).addButton((b) => b.setButtonText(`Show ${items.length - ROWS} more`).onClick((e) => { (e.currentTarget as HTMLElement).closest(".setting-item")?.remove(); rows(ROWS, items.length); }));
  };
  const row = (box: HTMLElement, kind: ReadableKind, i: ReadableItem): void => {
    const s = new Setting(box).setName(i.what).setDesc([i.where && `In “${i.where}”.`, i.note].filter(Boolean).join(" "));
    s.settingEl.addClass("stashpad-readable-item");
    const { open, encrypt, remove } = i;
    if (open) s.addButton((b) => b.setButtonText(open.label).onClick(() => void open.run()));
    if (encrypt) s.addButton((b) => b.setButtonText(encrypt.label ?? "Encrypt").setCta().onClick(() => void act(kind, [i], "encrypt")));
    if (remove) s.addButton((b) => b.setButtonText(remove.label).onClick(() => new ConfirmModal(plugin.app, `${remove.label}?`, remove.warn, remove.label, (yes) => { if (yes) void act(kind, [i], "remove"); }, "Cancel", true).open()));
  };
  void refresh();
}
