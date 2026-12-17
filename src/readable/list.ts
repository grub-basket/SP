/** 0.709.0 (RL-14): one list of readable content that belongs to something
 *  encrypted, and one message about it per start. */
import type StashpadPlugin from "../main";
import { readableDrafts } from "./drafts";
import { leftNotes } from "./left-notes";
import { oldVersions } from "./old-versions";
import { replies } from "./replies";
import { lookOf, startMessage } from "./rules";
import { secureFiles } from "./secure-files";
import { strayVersions } from "./stray-versions";
import { stuckVersions } from "./stuck-versions";
import type { Outcome, ReadableItem, ReadableKind } from "./types";

const KINDS: readonly ReadableKind[] = [replies, leftNotes, secureFiles, readableDrafts, oldVersions, stuckVersions, strayVersions];

/** `items` null: this kind couldn't be looked for. `partial`: there may be more. */
export interface Found { kind: ReadableKind; items: ReadableItem[] | null; partial: boolean }

export class ReadableList {
  constructor(private plugin: StashpadPlugin, private kinds: readonly ReadableKind[] = KINDS) {}

  async look(kinds = this.kinds): Promise<Found[]> {
    const sweep = this.plugin.historySweep;
    const look = lookOf(await sweep.lockedFiles.all(), sweep.liveNotes(), this.plugin.everyStashpad(), this.plugin.secureMarkerFolders()), partial = sweep.lockedFiles.unread > 0;
    const out: Found[] = [];
    for (const kind of kinds) {
      try { out.push({ kind, items: await kind.find(this.plugin, look), partial }); } catch (e) {
        // Not the error itself: it can name a file.
        console.warn(`[Stashpad] couldn't look for readable content (${kind.id})`, (e as Error)?.name);
        out.push({ kind, items: null, partial: true });
      }
    }
    return out;
  }

  /** Do it to the item as it is now: another device, or another tab, can have dealt
   *  with it since the list was drawn. Only what they
   *  were shown is removed. */
  async act(kind: ReadableKind, shown: ReadableItem, what: "encrypt" | "remove"): Promise<Outcome> {
    const now = (await this.look([kind]))[0].items?.find((i) => i.key === shown.key);
    if (!now) return "That's already been taken care of.";
    if (what === "remove" && now.mark !== shown.mark) return "It has changed since the list was made, so nothing was deleted. Look at it again first.";
    // It can't be encrypted any more: the note says why.
    return now[what] ? await now[what]!.run() : now.note ?? null;
  }

  /** Once per start: nothing when the list is empty. */
  async atStart(): Promise<void> {
    const counts = (await this.look()).flatMap(({ kind, items }) => {
      const n = (items ?? []).reduce((sum, i) => sum + (i.quiet ? 0 : i.size), 0);
      return n ? [kind.count(n)] : [];
    });
    if (!counts.length) return;
    this.plugin.notifications.show({
      message: startMessage(counts), kind: "warning", category: "system", duration: 0,
      actions: [{ label: "Show the list", onClick: () => this.plugin.openReadableList() }],
    });
  }
}
