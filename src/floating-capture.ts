import { App, setIcon } from "obsidian";
import { KeptText, leftAfterSend, ownText, watchText, type KeepTarget, type KeptCopy } from "./kept-text";

/** What the floating capture window writes to. Bound at open time to a specific
 *  note (the parent to nest under) so you keep capturing to the note you chose
 *  even while you scroll/read something else behind the window. */
export interface FloatingCaptureHost extends KeepTarget {
  /** Create one note from `text`, nested under the bound parent. Resolves
   *  true when the note was written; false when it was refused or failed
   *  (the host has said why). Phase 2 (m) round 1, 0.653.8. */
  createNote: (text: string) => Promise<boolean>;
  /** Called after a successful capture (the view repaints). */
  onAfter: () => void;
  /** Keep its text as a draft: what it's closed with (0.653.8), and while it's
   *  open (`copy.quiet`, 0.653.60), into the same draft each time. */
  keepOnClose: (text: string, copy?: KeptCopy) => void | Promise<void>;
}

const POS_KEY = "stashpad-floatcap-pos";

/** 0.463.0: a small, NON-BLOCKING, draggable capture window — "write while
 *  reading". Unlike QuickCaptureModal (a centered, backdrop-blocking Modal), this
 *  floats over the workspace so the note behind it stays visible and scrollable.
 *  One instance per view; re-opening re-binds the target and refocuses. */
export class FloatingCaptureWindow {
  private root: HTMLElement | null = null;
  private ta: HTMLTextAreaElement | null = null;
  private titleEl: HTMLElement | null = null;
  private host: FloatingCaptureHost | null = null;
  private flashTimer: number | null = null;
  private docCleanup: (() => void) | null = null;
  /** A send is writing (0.653.8): a second Enter / click waits for it. */
  private sending = false;
  /** 0.653.11 (review (m) r2 M2): the window's text when the running send
   *  started. Closing meanwhile keeps only what was typed beyond it; the
   *  send keeps it as a draft itself if the write then fails. */
  private inFlight: string | null = null;
  /** 0.653.60 (review (m) r22 M1): the copy of its text while it's open. */
  private kept = new KeptText();

  constructor(private app: App) {}

  openFor(label: string, host: FloatingCaptureHost): void {
    if (this.host) this.kept.drop(this.host); // its copy moves to the new note's folder
    this.host = host;
    if (!this.root) this.build();
    else void this.keepText(true);
    this.setLabel(label);
    this.root?.removeClass("is-hidden");
    // Defer focus so it lands after the element is laid out (mobile keyboards).
    window.setTimeout(() => this.ta?.focus(), 0);
  }

  private setLabel(label: string): void {
    if (this.titleEl) this.titleEl.setText(`Capture under: ${label}`);
  }

  private build(): void {
    const doc = this.app.workspace.containerEl.ownerDocument;
    const root = doc.body.createDiv({ cls: "stashpad-floatcap" });
    this.root = root;

    const header = root.createDiv({ cls: "stashpad-floatcap-header" });
    const grip = header.createSpan({ cls: "stashpad-floatcap-grip" });
    setIcon(grip, "grip-horizontal");
    this.titleEl = header.createSpan({ cls: "stashpad-floatcap-title", text: "Capture" });
    const close = header.createEl("button", { cls: "stashpad-floatcap-x", attr: { "aria-label": "Close" } });
    setIcon(close, "x");
    close.onclick = (e) => { e.preventDefault(); this.close(); };

    const ta = root.createEl("textarea", { cls: "stashpad-floatcap-input", attr: { rows: "3", placeholder: "Write a note… Enter to add, Esc to close" } });
    this.ta = ta;
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); void this.send(); }
      else if (e.key === "Escape") { e.preventDefault(); this.close(); }
      // Stop the app's global shortcuts from firing while typing here.
      e.stopPropagation();
    });

    const bar = root.createDiv({ cls: "stashpad-floatcap-bar" });
    const flash = bar.createSpan({ cls: "stashpad-floatcap-flash" });
    flash.dataset.role = "flash";
    const send = bar.createEl("button", { cls: "mod-cta stashpad-floatcap-send", text: "Add" });
    send.onclick = (e) => { e.preventDefault(); void this.send(); };

    this.restorePosition();
    this.wireDrag(header);
    this.docCleanup = watchText(this, root);
  }

  /** The text that is the window's own: without what a running send is writing. */
  private ownText(): string {
    return ownText(this.inFlight, this.ta?.value ?? "");
  }
  async keepText(quiet: boolean): Promise<void> {
    const text = this.ownText();
    if (!this.host) return;
    if (text) await this.kept.save(text, quiet, this.host);
    else if (this.inFlight === null) this.kept.drop(this.host); // else the send settles it
  }
  keeps(id: string): boolean { return this.kept.has(id); }
  letGo(): void { this.kept.letGo(); }

  /** Phase 2 (m) round 1, 0.653.8: the text is cleared only once the note
   *  was written (the host used to drop createNoteUnder's null, so a refused
   *  or failed write cleared the text and still said "Added"), one send at a
   *  time (a second Enter during a slow write made a second note), and only
   *  the part that was sent: text typed while it was writing stays. */
  private async send(): Promise<void> {
    if (this.sending) return;
    const ta = this.ta, host = this.host;
    const before = ta?.value ?? "";
    const text = before.trim();
    if (!text || !ta || !host) return;
    this.sending = true;
    this.inFlight = before;
    const kept = this.kept, settled = kept.hold();
    let ok = false;
    try {
      ok = await host.createNote(text);
      if (this.ta !== ta) {
        // Closed while writing: close() kept only what was typed beyond the
        // send, so a send that failed keeps its own text now.
        if (!ok) await this.keepLoudly(kept, text, host);
        else { kept.drop(host); host.onAfter(); }
        return;
      }
      if (!ok) { this.flash("Not added: your text is still here"); return; }
      host.onAfter();
      // 0.664.0 (review lows L74, L325): text changed in the middle meanwhile
      // stays whole, so say the note was added: Enter would add a second one.
      const now = ta.value, left = leftAfterSend(before, now);
      if (left !== now) ta.value = left;
      if (this.ta === ta) ta.focus();
      this.flash(left && left === now ? "Added as it was. Your changed text is still here" : "Added ✓");
    } catch (err) {
      console.warn("[Stashpad] floating capture failed", err);
      if (this.ta !== ta) await this.keepLoudly(kept, text, host);
      else this.flash("Couldn't add: your text is still here");
    } finally {
      settled();
      this.sending = false;
      this.inFlight = null;
      if (this.ta === ta) void this.keepText(true); // what's left in it; nothing: its copy goes
    }
  }

  private async keepLoudly(kept: KeptText, text: string, host: FloatingCaptureHost): Promise<void> {
    try { await kept.save(text, false, host); } catch (e) { console.warn("[Stashpad] keeping the capture text failed", e); }
  }

  private flash(msg: string): void {
    const el = this.root?.querySelector<HTMLElement>('[data-role="flash"]');
    if (!el) return;
    el.setText(msg);
    el.addClass("is-shown");
    if (this.flashTimer != null) window.clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => el.removeClass("is-shown"), 1400);
  }

  private wireDrag(handle: HTMLElement): void {
    handle.addEventListener("pointerdown", (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest(".stashpad-floatcap-x")) return;
      e.preventDefault();
      const root = this.root;
      if (!root) return;
      const r = root.getBoundingClientRect();
      const offX = e.clientX - r.left, offY = e.clientY - r.top;
      const move = (ev: PointerEvent): void => {
        const maxX = window.innerWidth - root.offsetWidth;
        const maxY = window.innerHeight - root.offsetHeight;
        const x = Math.max(0, Math.min(ev.clientX - offX, Math.max(0, maxX)));
        const y = Math.max(0, Math.min(ev.clientY - offY, Math.max(0, maxY)));
        root.style.left = `${x}px`;
        root.style.top = `${y}px`;
        root.addClass("is-positioned"); // clears the default bottom-right anchor via CSS
      };
      const up = (): void => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        this.savePosition();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
  }

  private restorePosition(): void {
    const root = this.root;
    if (!root) return;
    try {
      const raw = window.localStorage.getItem(POS_KEY);
      if (raw) {
        const p = JSON.parse(raw) as { x: number; y: number };
        if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
          // Clamp into the current viewport in case the window shrank since.
          const x = Math.max(0, Math.min(p.x, window.innerWidth - 80));
          const y = Math.max(0, Math.min(p.y, window.innerHeight - 40));
          root.style.left = `${x}px`;
          root.style.top = `${y}px`;
          root.addClass("is-positioned"); // clears the default bottom-right anchor via CSS
          return;
        }
      }
    } catch { /* fall through to the default corner */ }
    // Default: bottom-right, out of the way (CSS provides the fallback anchor).
  }

  private savePosition(): void {
    const root = this.root;
    if (!root) return;
    try {
      const r = root.getBoundingClientRect();
      window.localStorage.setItem(POS_KEY, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) }));
    } catch { /* position is a convenience; ignore storage failures */ }
  }

  /** 0.653.8: closing (Esc, the X, or the tab closing) with text in the
   *  window keeps that text as a draft instead of throwing it away. */
  close(): void {
    // 0.653.11: text a running send is writing is that send's to keep.
    const left = this.ownText(), host = this.host;
    if (left && host) void this.keepLoudly(this.kept, left, host);
    else if (host && this.inFlight === null) this.kept.drop(host);
    this.kept = new KeptText();
    if (this.flashTimer != null) { window.clearTimeout(this.flashTimer); this.flashTimer = null; }
    this.docCleanup?.();
    this.docCleanup = null;
    this.root?.remove();
    this.root = null;
    this.ta = null;
    this.titleEl = null;
    this.host = null;
  }
}
