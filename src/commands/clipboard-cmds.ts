import { Notice, SuggestModal } from "obsidian";
import type { TreeNode } from "../types";
import { getSettings } from "../settings";
import { extractCodeBlocks, extractLinks } from "../view-helpers";
import type { StashpadView } from "../view";
import { copyText } from "../cross-vault-clipboard";

/** Clipboard command group extracted from StashpadView (view-split stage 5).
 *  Free functions taking the view; they call back into the view's public
 *  surface (getActionTargets, stripFrontmatter, titleForNode, titleList,
 *  formatTimeInline, notifications, tree). Behavior is identical to when these
 *  lived inline as `cmd*` methods. */

/** False when the clipboard refused (said already): nothing was copied. */
export async function cmdCopy(view: StashpadView, withTimestamps = false): Promise<boolean> {
  const targets = view.getActionTargets();
  if (!targets.length) return false;
  const prefix = withTimestamps;
  const out: string[] = [];
  for (const t of targets) {
    if (!t.file) continue;
    const raw = await view.app.vault.cachedRead(t.file);
    const body = view.stripFrontmatter(raw).trim();
    // 0.188.0: task checkbox + color/alias metadata prefix. Plain-copy has no
    // leading dash, so add one ("- ") ONLY for a task (a checkbox needs it to
    // render); a colour-only prefix renders fine inline without a dash.
    const { needsDash, checkbox, meta } = view.copyMetaPrefix(t);
    const lead = `${needsDash ? "- " : ""}${checkbox}${meta}`;
    const ts = prefix ? `${view.formatTimeInline(t.created)} ` : "";
    out.push(`${lead}${ts}${body}`);
  }
  // 0.188.1: join consecutive SINGLE-LINE items (tasks / short notes) with a
  // single newline so a copied task list stays a tight checklist — the old blank
  // line between every item split the checkboxes into a loose list. The blank-line
  // separator is kept only around a multi-line item, where prose wants the gap.
  let joined = out[0] ?? "";
  for (let i = 1; i < out.length; i++) {
    const gap = out[i - 1].includes("\n") || out[i].includes("\n") ? "\n\n" : "\n";
    joined += gap + out[i];
  }
  if (!(await copyText(joined))) return false;
  view.plugin.notifications.show({
    message: `Copied ${view.titleListForCopy(targets, 3, withTimestamps)} to clipboard`,
    kind: "success",
    category: "system",
    affectedIds: targets.map((t) => t.id),
    folder: view.noteFolder,
  });
  return true;
}

/** Copy the contents of a fenced codeblock from the cursor row's body.
 *  - 0 codeblocks → info toast.
 *  - 1 codeblock  → copy silently with a success toast.
 *  - 2+ blocks    → pick one via a SuggestModal (with a "Copy all"
 *                   choice at the end that joins them with blank lines).
 *  Operates on the first selected note when there's a selection,
 *  otherwise the cursor row. 0.61.0. */
export async function cmdCopyCodeBlock(view: StashpadView): Promise<void> {
  const targets = view.getActionTargets();
  if (!targets.length || !targets[0].file) { new Notice("Nothing to copy from."); return; }
  const node = targets[0];
  const raw = await view.app.vault.cachedRead(node.file!);
  const body = view.stripFrontmatter(raw);
  const blocks = extractCodeBlocks(body);
  if (blocks.length === 0) {
    view.plugin.notifications.show({
      message: `No codeblock found in "${view.shownTitle(node)}".`,
      kind: "info",
      category: "system",
      affectedIds: [node.id],
      folder: view.noteFolder,
    });
    return;
  }
  if (blocks.length === 1) {
    if (!(await copyText(blocks[0].code))) return;
    view.plugin.notifications.show({
      message: `Copied codeblock${blocks[0].lang ? ` (${blocks[0].lang})` : ""} from "${view.shownTitle(node)}".`,
      kind: "success",
      category: "system",
      affectedIds: [node.id],
      folder: view.noteFolder,
    });
    return;
  }
  // Multiple — pick one (or all). Lightweight SuggestModal.
  type Item = { kind: "one" | "all"; idx: number; label: string };
  const items: Item[] = blocks.map((b, i) => ({
    kind: "one" as const,
    idx: i,
    label: `${i + 1}. ${b.lang || "(no language)"} — ${b.code.split("\n")[0].slice(0, 60)}${b.code.includes("\n") ? "…" : ""}`,
  }));
  items.push({ kind: "all", idx: -1, label: `Copy all ${blocks.length} blocks (joined with blank lines)` });
  const modal = new (class extends SuggestModal<Item> {
    getSuggestions(query: string): Item[] {
      const q = query.trim().toLowerCase();
      if (!q) return items;
      const tokens = q.split(/\s+/).filter(Boolean);
      return items.filter((it) => {
        const h = it.label.toLowerCase();
        return tokens.every((t) => h.includes(t));
      });
    }
    renderSuggestion(item: Item, el: HTMLElement): void {
      el.createDiv({ cls: "stashpad-suggest-title", text: item.label });
    }
    onChooseSuggestion(item: Item): void { void this.copy(item); }
    private async copy(item: Item): Promise<void> {
      const text = item.kind === "all"
        ? blocks.map((b) => b.code).join("\n\n")
        : blocks[item.idx].code;
      if (!(await copyText(text))) return;
      view.plugin.notifications.show({
        message: item.kind === "all"
          ? `Copied all ${blocks.length} codeblocks from "${view.shownTitle(node)}".`
          : `Copied codeblock${blocks[item.idx].lang ? ` (${blocks[item.idx].lang})` : ""} from "${view.shownTitle(node)}".`,
        kind: "success",
        category: "system",
        affectedIds: [node.id],
        folder: view.noteFolder,
      });
    }
  })(view.app);
  modal.setPlaceholder(`${blocks.length} codeblocks in "${view.titleForNode(node)}" — pick one to copy.`);
  modal.open();
}

/** 0.385.0: copy the first hyperlink in the cursor row's note (or pick one / all
 *  when several exist). Mirrors cmdCopyCodeBlock — the OG-Stashpad "copy code from
 *  codeblock" gesture, but for links. */
export async function cmdCopyLinks(view: StashpadView): Promise<void> {
  const targets = view.getActionTargets();
  if (!targets.length || !targets[0].file) { new Notice("Nothing to copy from."); return; }
  const node = targets[0];
  const raw = await view.app.vault.cachedRead(node.file!);
  const body = view.stripFrontmatter(raw);
  const links = extractLinks(body);
  const notify = (message: string, kind: "info" | "success"): void => {
    view.plugin.notifications.show({ message, kind, category: "system", affectedIds: [node.id], folder: view.noteFolder });
  };
  if (links.length === 0) { notify(`No link found in "${view.shownTitle(node)}".`, "info"); return; }
  if (links.length === 1) {
    if (!(await copyText(links[0].url))) return;
    notify(`Copied link from "${view.shownTitle(node)}".`, "success");
    return;
  }
  // Several — pick one (or all). Item 1 is the FIRST link ("copy first link").
  type Item = { kind: "one" | "all"; idx: number; label: string };
  const items: Item[] = links.map((l, i) => ({
    kind: "one" as const,
    idx: i,
    label: `${i + 1}. ${l.url}${l.text && l.text !== l.url ? `  — ${l.text.slice(0, 40)}` : ""}`,
  }));
  items.push({ kind: "all", idx: -1, label: `Copy all ${links.length} links (one per line)` });
  const modal = new (class extends SuggestModal<Item> {
    getSuggestions(query: string): Item[] {
      const q = query.trim().toLowerCase();
      if (!q) return items;
      const tokens = q.split(/\s+/).filter(Boolean);
      return items.filter((it) => tokens.every((t) => it.label.toLowerCase().includes(t)));
    }
    renderSuggestion(item: Item, el: HTMLElement): void {
      el.createDiv({ cls: "stashpad-suggest-title", text: item.label });
    }
    onChooseSuggestion(item: Item): void { void this.copy(item); }
    private async copy(item: Item): Promise<void> {
      const text = item.kind === "all" ? links.map((l) => l.url).join("\n") : links[item.idx].url;
      if (!(await copyText(text))) return;
      notify(item.kind === "all"
        ? `Copied all ${links.length} links from "${view.shownTitle(node)}".`
        : `Copied link from "${view.shownTitle(node)}".`, "success");
    }
  })(view.app);
  modal.setPlaceholder(`${links.length} links in "${view.titleForNode(node)}" — pick one (or all) to copy.`);
  modal.open();
}

/** Copy the note(s) you have selected, plus everything nested under them.
 *
 *  0.259.0: the `focused note` fallback that used to sit here was DEAD — a list
 *  row is always selected, so `getActionTargets()` never came back empty and
 *  the fallback could not fire. "Copy the focused subtree" now has its own
 *  entry point (`cmdCopyFocusedSubtree`) that means it, rather than being an
 *  unreachable branch of this one. */
export async function cmdCopyTree(view: StashpadView, withTimestamps = false): Promise<void> {
  // 0.279.15: collapse a nested selection (parent + its descendants, e.g. Mod+A
  // from the heading) to top-level roots, so each subtree is emitted ONCE with the
  // real ancestor as its outline root — not a child mistaken for the parent.
  const roots = view.collapseNestedTargets(view.getActionTargets());
  if (roots.length === 0) { new Notice("Nothing to copy."); return; }
  await copyTreeFromRoots(view, roots, withTimestamps);
}

/** 0.279.9: Copy tree, forcing the `[L<n>]` level-marker format regardless of the
 *  setting — an on-demand indent-safe copy the user can bind to a hotkey. */
export async function cmdCopyTreeLevelMarkers(view: StashpadView, withTimestamps = false): Promise<void> {
  const roots = view.collapseNestedTargets(view.getActionTargets());
  if (roots.length === 0) { new Notice("Nothing to copy."); return; }
  await copyTreeFromRoots(view, roots, withTimestamps, true);
}

/** Copy the note you are currently INSIDE plus its whole subtree, regardless of
 *  what happens to be selected in the list.
 *
 *  0.259.0: the palette command has been named "Copy focused subtree" all
 *  along, and the settings text promised "the focused note + all descendants",
 *  but both ran the selection-based copy above — so it copied whichever child
 *  row was selected, which (since one always is) meant it never once did what
 *  its own name said. */
export async function cmdCopyFocusedSubtree(view: StashpadView, withTimestamps = false): Promise<void> {
  const focused = view.tree.get(view.focusId);
  if (!focused?.file) {
    new Notice("No focused note to copy — open a note first.");
    return;
  }
  await copyTreeFromRoots(view, [focused], withTimestamps);
}

async function copyTreeFromRoots(view: StashpadView, roots: TreeNode[], withTimestamps = false, forceLevelMarkers = false): Promise<void> {
  const prefix = withTimestamps;
  // 0.279.4: level-marker mode — prefix each line with `[L<n>]` (root = L1) INSTEAD
  // of leading indentation, so depth survives paste into apps that strip whitespace.
  // Relative to the copied root: what's L1 here is the parent of the selection, not
  // its absolute depth in the folder. See docs/public/level-markers.md.
  // 0.279.9: the dedicated command forces it on; otherwise follow the setting.
  const levelMarkers = forceLevelMarkers || getSettings().copyTreeLevelMarkers;
  const lines: string[] = [];
  const walk = async (node: TreeNode, depth: number): Promise<void> => {
    if (node.file) {
      const raw = await view.app.vault.cachedRead(node.file);
      // 0.300.0: PRESERVE intra-note newlines. This used to be
      // `.split(/\r?\n/).join(" ")`, which collapsed a multi-line body (e.g. a
      // bulleted list) into one run-on line — pasting a copied tree whose last
      // note held a list produced a single spaced-out line instead of the list.
      // Keep the body's own lines; continuation lines are indented to sit under
      // the note's bullet (indent + 2 cols, the width of the "- " marker) so the
      // list still reads as a nested list wherever whitespace survives.
      const body = view.stripFrontmatter(raw).trim();
      const ts = prefix ? `${view.formatTimeInline(node.created)} ` : "";
      // 0.188.0: checkbox + colour metadata go AFTER the bullet dash this format
      // already emits (needsDash ignored — the "- " is always present here).
      const { checkbox, meta } = view.copyMetaPrefix(node);
      // 0.279.13: level-marker mode KEEPS the indentation + bullet and inserts the
      // `[L<n>]` marker after the dash. The marker is the robust depth signal for
      // apps that strip whitespace; keeping the real indentation means it still
      // reads as a normal outline where whitespace survives, and the markers can be
      // stripped later with a regex (`\[L\d+\]\s`) to recover a plain indented list.
      const indent = "  ".repeat(depth);
      const head = levelMarkers
        ? `${indent}- [L${depth + 1}] ${checkbox}${meta}${ts}`
        : `${indent}- ${checkbox}${meta}${ts}`;
      // 0.300.0: first body line rides the bullet line; the rest align under it.
      // Blank interior lines stay blank (no stray indent) so we don't inject
      // trailing whitespace or break fenced code blocks worse than before.
      const contIndent = indent + "  ";
      const bodyLines = body.split(/\r?\n/);
      lines.push(bodyLines
        .map((ln, i) => (i === 0 ? head + ln : (ln.length ? contIndent + ln : "")))
        .join("\n"));
    }
    for (const c of view.tree.getChildren(node.id)) await walk(c, depth + 1);
  };
  for (const r of roots) await walk(r, 0);
  const outline = lines.join("\n");
  if (!(await copyText(outline))) return;
  // 0.99.13: also load the note clipboard (copy mode) with the whole stack, so
  // Copy tree participates in paste like Mod+C does — paste in the LIST clones
  // the stack(s), paste in a COMPOSER drops the outline text in. (Mod+C copies
  // the selection; Copy tree copies the selected note + all its descendants.)
  view.plugin.clearNoteClipboard();
  view.plugin.noteClipboard = { mode: "copy", folder: view.noteFolder, ids: roots.map((r) => r.id), text: outline };
  view.render(); // paint the copy-pending tint
  view.plugin.notifications.show({
    message: `Copied tree of ${view.titleListForCopy(roots, 3, withTimestamps)} (${lines.length} entries) — paste in the list to clone, in a note to drop the outline in`,
    kind: "success",
    category: "system",
    affectedIds: roots.map((r) => r.id),
    folder: view.noteFolder,
  });
}

/** Copy selection (or cursor row, or focused note) as a bullet list of
 *  ![[embed]] links, indented by nesting depth. Useful for transcluding a
 *  subtree into a regular Obsidian note. */
export async function cmdCopyOutline(view: StashpadView): Promise<void> {
  let roots = view.getActionTargets();
  if (roots.length === 0) {
    const focused = view.enclosingNote();
    if (focused) roots = [focused];
  }
  if (roots.length === 0) { new Notice("Nothing to copy."); return; }
  const lines: string[] = [];
  const walk = (node: TreeNode, depth: number) => {
    if (!node.file) return;
    const indent = "  ".repeat(depth);
    // 0.188.0: checkbox + colour metadata after the bullet dash, before the embed.
    const { checkbox, meta } = view.copyMetaPrefix(node);
    lines.push(`${indent}- ${checkbox}${meta}![[${node.file.basename}]]`);
    for (const c of view.tree.getChildren(node.id)) walk(c, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  if (!(await copyText(lines.join("\n")))) return;
  view.plugin.notifications.show({
    message: `Copied outline of ${view.titleList(roots)} (${lines.length} entr${lines.length === 1 ? "y" : "ies"})`,
    kind: "success",
    category: "system",
    affectedIds: roots.map((r) => r.id),
    folder: view.noteFolder,
  });
}
