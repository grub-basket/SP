/** 0.631.0 — keep secure folders out of Obsidian's startup snapshot.
 *
 *  Obsidian 1.15 (desktop) saves a "startup snapshot" of the window to show
 *  while it starts next time: the rendered HTML of the title bar and the whole
 *  workspace (every visible element, input values included), plus the layout.
 *  It is written to `<app data>/snapshots/<vault id>.snapshot` on reload or
 *  quit (`beforeunload`) AND whenever the window has been out of focus for two
 *  seconds. Whatever a secure folder's tab shows (note text, titles, file
 *  names, a Find query) was written to disk in the clear (found in the step-6
 *  canary scan, 2026-12-01; step 5's scan ran before the window had ever been
 *  unfocused).
 *
 *  The renderer hands the snapshot to the main process with
 *  `electron.ipcRenderer.send("startup-snapshot-save", { html, layout, … })`.
 *  This wraps that one call: before it goes, every secure screen in the HTML
 *  (an element whose class list has `stashpad-secure-view`: the list and the
 *  Deleted notes screen, composer and Find box included) is emptied. If that
 *  fails, or any OTHER field of the payload holds a secure screen, the
 *  snapshot is NOT sent (Obsidian keeps its previous one, or none): never an
 *  unscrubbed one. Other messages pass through untouched.
 *
 *  A snapshot written before this (0.620–0.630) keeps its text until the next
 *  save replaces it (the first focus loss or quit after updating); Obsidian
 *  may show it once at the next start, before plugins load.
 *
 *  The HTML is parsed with DOMParser into a detached document (no scripts run,
 *  nothing is fetched) and written back out. Desktop only: there is no
 *  `window.electron` on a phone. */

export const STARTUP_SNAPSHOT_CHANNEL = "startup-snapshot-save";
/** Every secure screen's root carries this class (src/secure-view.ts). */
export const SECURE_SCREEN_CLASS = "stashpad-secure-view";

/** Whether `s` holds an ELEMENT carrying the secure screen class (a class
 *  attribute naming it), as opposed to the stylesheet text Obsidian copies
 *  into every snapshot (which names the class in its selectors). Plain or
 *  JSON-escaped quotes. */
export function holdsSecureScreen(s: string): boolean {
  return /class=\\?["'][^"'\\]*\bstashpad-secure-view\b/.test(s);
}

/** `html` with every secure screen emptied (the element itself kept, so the
 *  startup placeholder keeps its layout). Unchanged when there is none.
 *  Throws if the result would still hold a secure screen's content. */
export function scrubSnapshotHtml(html: string, parse: (html: string) => Document = (h) => new DOMParser().parseFromString(h, "text/html")): string {
  if (!holdsSecureScreen(html)) return html;
  const doc = parse(html);
  const screens = Array.from(doc.getElementsByClassName(SECURE_SCREEN_CLASS));
  for (const el of screens) {
    while (el.firstChild) el.removeChild(el.firstChild);
    // The folder's path is plain (not secret), but nothing else is kept.
    for (const a of Array.from(el.attributes)) if (a.name !== "class") el.removeAttribute(a.name);
  }
  const out = `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
  // Every secure screen is empty now.
  const check = parse(out);
  for (const el of Array.from(check.getElementsByClassName(SECURE_SCREEN_CLASS))) {
    if (el.childNodes.length) throw new Error("a secure screen is still in the snapshot");
  }
  return out;
}

/** The payload with its `html` scrubbed, or null when it must not be sent:
 *  the scrub failed, or another field holds a secure screen (a field this
 *  doesn't know how to scrub; review: a future second HTML field). */
export function scrubSnapshotPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== "object") {
    return typeof payload === "string" && holdsSecureScreen(payload) ? null : payload;
  }
  const out: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  for (const [k, v] of Object.entries(out)) {
    if (k === "html" && typeof v === "string") { out[k] = scrubSnapshotHtml(v); continue; }
    const text = typeof v === "string" ? v : JSON.stringify(v ?? null);
    if (holdsSecureScreen(text)) return null;
  }
  return out;
}

type Ipc = { send: (channel: string, ...args: unknown[]) => void };

/** How many times, in all, one install puts a new wrapper on top before it
 *  gives up and fails closed (see ensure). */
export const MAX_REWRAPS = 20;

/* Scope (decided after five review rounds, 2026-12-01): this guards against
 * OBSIDIAN writing a secure screen into its snapshot. Defending against
 * another plugin that tampers with Obsidian's IPC is out of scope: every
 * plugin runs in the same window and can read a secure tab from the page
 * itself (Help's honest list says other plugins can see a shown note). What
 * this does about interference is bounded and fails closed: re-wrap when our
 * wrapper is gone, at most MAX_REWRAPS times in a run (no pile-up), then
 * `onUnguarded` for the rest of the run (the plugin blanks every secure
 * screen, locks the secure folders and opens none until Obsidian restarts).
 * Known gaps, accepted: the chain is checked just before Obsidian starts its
 * 2-second snapshot timer and on beforeunload, not when the snapshot is sent
 * (a plugin putting back an older `send` after that check defeats it); a
 * plugin wrapping `send` after ours sees the raw snapshot first. */

/** Wrap `ipc.send` so the startup snapshot is scrubbed (or dropped) before it
 *  leaves the renderer.
 *
 *  `win`: the snapshot is taken on its `beforeunload` and `focuschange`. Just
 *  before each (capture phase: before Obsidian's own listeners), this checks
 *  that a wrapper of this install is still somewhere in the chain `send` runs
 *  through, by sending a private probe message that only its own wrappers
 *  answer (and swallow). Only when the probe goes unanswered (another plugin
 *  put back a `send` saved from before ours) is a new wrapper put on top,
 *  within the run's limit (see the scope note above). An unanswered probe
 *  goes to the main process on a channel nobody listens to: nothing happens.
 *
 *  Returns the undo: when ours is on top, `send` goes back to exactly what it
 *  wraps (review: restoring the function from install time brought back a
 *  stale wrapper of a plugin turned off since, or cut a live one out); when
 *  something wrapped over ours, it stays (it still only scrubs). Null when
 *  there is no IPC to wrap. */
export function installSnapshotScrub(ipc: Ipc | null | undefined, win?: Pick<Window, "addEventListener" | "removeEventListener">,
  opts: { onUnguarded?: () => void } = {}): (() => void) | null {
  if (!ipc || typeof ipc.send !== "function") return null;
  const probe = `stashpad-snapshot-probe:${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  let answered = false;
  const wrap = (inner: Ipc["send"]): Ipc["send"] => function (this: unknown, channel: string, ...args: unknown[]): void {
    if (channel === probe) { answered = true; return; }
    if (channel === STARTUP_SNAPSHOT_CHANNEL) {
      let clean: unknown;
      try { clean = scrubSnapshotPayload(args[0]); } catch { return; }   // never an unscrubbed snapshot
      if (clean === null) return;
      args[0] = clean;
    }
    return inner.apply(this, [channel, ...args]);
  };
  let inner = ipc.send;
  let ours = wrap(inner);
  ipc.send = ours;
  // The probe carries a payload (a wrapper that throws on an empty call lets
  // it through). Re-wraps are counted over the whole run and never reset
  // (review: a reset let a plugin that keeps itself on top grow the chain
  // forever); past MAX_REWRAPS the guard is given up for the run and
  // `onUnguarded` runs before every snapshot from then on (sticky).
  let rewraps = 0;
  let gaveUp = false;
  const failClosed = (): void => { try { opts.onUnguarded?.(); } catch { /* its own problem */ } };
  const ensure = (): void => {
    if (gaveUp) { failClosed(); return; }
    answered = false;
    try { ipc.send(probe, {}); } catch { /* a wrapper above us that throws: see below */ }
    if (answered) return;
    if (rewraps >= MAX_REWRAPS) { gaveUp = true; failClosed(); return; }
    rewraps++;
    inner = ipc.send;
    ours = wrap(inner);
    ipc.send = ours;
  };
  win?.addEventListener("beforeunload", ensure, { capture: true });
  win?.addEventListener("focuschange", ensure, { capture: true });
  return () => {
    win?.removeEventListener("beforeunload", ensure, { capture: true });
    win?.removeEventListener("focuschange", ensure, { capture: true });
    if (ipc.send === ours) ipc.send = inner;
  };
}
