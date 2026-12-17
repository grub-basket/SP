import { App, Component, Modal } from "obsidian";
import type StashpadPlugin from "./main";
import { renderTaskTriage, defaultTaskTriageState, type TaskTriageState } from "./task-render";

/** 0.126.0: a roomier, full-modal "Daily review" for tasks — the same grouped
 *  task triage as the Tasks panel, but with space. Rendering is shared with the
 *  full-tab "All tasks" aggregate via renderTaskTriage. */
export class TaskReviewModal extends Modal {
  private state: TaskTriageState = defaultTaskTriageState();
  constructor(app: App, private plugin: StashpadPlugin) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("stashpad-task-review-modal");
    this.titleEl.setText("Daily task review");
    this.draw();
    // 0.665.2: a tick redraws before the metadata cache has the change, and
    // nothing drew it again. Same triggers as the "All tasks" tab.
    const touch = (f: { path: string; parent?: { path: string } | null }): void => {
      if (f.path.endsWith(".md") && this.plugin.stashpadFolderMemoCovers((f.parent?.path ?? "").replace(/\/+$/, "")) !== false) this.redrawSoon();
    };
    this.events.load();
    this.events.registerEvent(this.app.metadataCache.on("changed", touch));
    this.events.registerEvent(this.app.vault.on("delete", touch));
    this.events.registerEvent(this.app.vault.on("rename", touch));
  }

  private events = new Component();
  private timer: number | null = null;
  private redrawSoon(): void {
    if (this.timer != null) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      // Not under an open filter menu or a half-typed name.
      const on = this.contentEl.ownerDocument.activeElement;
      if (on && this.contentEl.contains(on) && /^(INPUT|SELECT)$/.test(on.tagName)) { this.redrawSoon(); return; }
      const at = [this.contentEl, this.modalEl].map((el) => [el, el.scrollTop] as const);
      this.draw();
      for (const [el, top] of at) el.scrollTop = top;
    }, 400);
  }

  private draw(): void {
    renderTaskTriage(this.contentEl, this.app, this.plugin, this.state, {
      onOpen: (folder, id) => { void this.plugin.revealNoteByRef(folder, id); this.close(); },
    });
  }

  onClose(): void {
    this.events.unload();
    if (this.timer != null) window.clearTimeout(this.timer);
    this.contentEl.empty();
  }
}
