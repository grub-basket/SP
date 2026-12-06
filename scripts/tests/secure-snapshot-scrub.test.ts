// Run via `node scripts/tests/run.mjs`.
// 0.631.0: Obsidian's startup snapshot never carries a secure screen
// (src/secure-snapshot-scrub.ts). Node has no DOMParser, so the parsing half
// is driven with a tiny stand-in parser here and checked for real live (the
// snapshot file on disk); the wrapper's routing and its fail-closed rule are
// tested as they are.
import { MAX_REWRAPS, STARTUP_SNAPSHOT_CHANNEL, holdsSecureScreen, installSnapshotScrub, scrubSnapshotHtml, scrubSnapshotPayload } from "../../src/secure-snapshot-scrub";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

eq(STARTUP_SNAPSHOT_CHANNEL, "startup-snapshot-save", "the channel Obsidian 1.15 uses");

// No secure screen: returned as is, never parsed. (Review: Obsidian copies
// the stylesheet into every snapshot, and it names the class in selectors:
// that alone is not a secure screen.)
{
  let parsed = 0;
  const css = "<style>.stashpad-secure-view { display: flex; } .stashpad-secure-viewer-modal { width: 1px; }</style>";
  const html = `<!DOCTYPE html><html><head>${css}</head><body><div class="workspace">plain</div></body></html>`;
  eq(scrubSnapshotHtml(html, () => { parsed++; throw new Error("no"); }), html, "html without a secure screen is unchanged");
  eq(parsed, 0, "and isn't parsed (the stylesheet's selectors don't count)");
  assert(!holdsSecureScreen(css), "selectors aren't a secure screen");
  assert(holdsSecureScreen('<div class="stashpad-secure-view">'), "an element is");
  assert(holdsSecureScreen('<div class="stashpad-secure-view stashpad-secure-trash">'), "with other classes too");
  assert(holdsSecureScreen('<div class="x stashpad-secure-view">'), "anywhere in the class list");
  assert(holdsSecureScreen('{"a":"<div class=\\"stashpad-secure-view\\">"}'), "JSON-escaped quotes too");
  assert(!holdsSecureScreen('<div class="stashpad-secure-viewer">'), "the viewer's class is a different name");
}

// The payload: html scrubbed; any OTHER field holding a secure screen drops
// the whole snapshot (review: a future second HTML field).
{
  eq(scrubSnapshotPayload({ html: "<div class=\"workspace\">x</div>", layout: "{}" }), { html: "<div class=\"workspace\">x</div>", layout: "{}" }, "a payload without a secure screen is unchanged");
  eq(scrubSnapshotPayload({ html: "<div>x</div>", popout: "<div class=\"stashpad-secure-view\">SECRET</div>" }), null, "another field with a secure screen: dropped");
  eq(scrubSnapshotPayload({ html: "<div>x</div>", nested: { h: "<div class=\"stashpad-secure-view\">S</div>" } }), null, "also when nested");
  eq(scrubSnapshotPayload("<div class=\"stashpad-secure-view\">S</div>"), null, "a bare string with one: dropped");
  eq(scrubSnapshotPayload(null), null, "null passes as null");
}

// With a stand-in parser: secure screens are emptied, the rest kept.
{
  type El = { className: string; children: El[]; text: string; attrs: Record<string, string> };
  const tree = (): El => ({
    className: "", attrs: {}, text: "", children: [
      { className: "workspace", attrs: {}, text: "plain text", children: [] },
      { className: "stashpad-secure-view", attrs: { "data-secure-folder": "A/Sec" }, text: "", children: [
        { className: "stashpad-note-text", attrs: {}, text: "SECRET", children: [] },
      ] },
    ],
  });
  // A minimal Document-like object over El (only what the scrub uses).
  const toDoc = (root: El): any => {
    const wrap = (e: El): any => ({
      get firstChild() { return e.children[0] ? wrap(e.children[0]) : (e.text ? { t: e.text } : null); },
      removeChild() { if (e.children.length) e.children.shift(); else e.text = ""; },
      get childNodes() { return [...e.children, ...(e.text ? [e.text] : [])]; },
      get attributes() { return Object.keys(e.attrs).map((name) => ({ name })); },
      removeAttribute(n: string) { delete e.attrs[n]; },
    });
    const all = (e: El): El[] => [e, ...e.children.flatMap(all)];
    const ser = (e: El): string => `<div class="${e.className}"${Object.entries(e.attrs).map(([k, v]) => ` ${k}="${v}"`).join("")}>${e.text}${e.children.map(ser).join("")}</div>`;
    return {
      getElementsByClassName: (c: string) => all(root).filter((e) => e.className.split(" ").includes(c)).map(wrap),
      documentElement: { get outerHTML() { return ser(root); } },
    };
  };
  let last: El | null = null;
  const parse = (h: string): Document => {
    if (h.startsWith("<!DOCTYPE html><div")) {
      // The re-check parse: rebuild from what was written (emptied screen?).
      const empty = /class="stashpad-secure-view"><\/div>/.test(h);
      const t = tree();
      if (empty) { t.children[1].children = []; t.children[1].attrs = {}; }
      return toDoc(t);
    }
    last = tree();
    return toDoc(last);
  };
  const out = scrubSnapshotHtml("<html><body><div class=\"stashpad-secure-view\">SECRET</div></body></html>", parse);
  assert(!out.includes("SECRET"), "the secure screen's text is gone");
  assert(out.includes("plain text"), "the rest of the workspace is kept");
  assert(!out.includes("data-secure-folder"), "the secure screen keeps no attributes");
  assert(out.startsWith("<!DOCTYPE html>"), "written back as a document");
}

// The wrapper: only the snapshot channel is touched; a scrub that fails drops
// the snapshot (here: no DOMParser in Node, so a secure screen can't be
// scrubbed); other channels and snapshots without a secure screen pass.
{
  const sent: { channel: string; args: unknown[] }[] = [];
  const ipc = { send(channel: string, ...args: unknown[]) { sent.push({ channel, args }); } };
  const orig = ipc.send;
  const undo = installSnapshotScrub(ipc);
  assert(!!undo && ipc.send !== orig, "send is wrapped");
  ipc.send("other-channel", { html: "<div class=\"stashpad-secure-view\">SECRET</div>" });
  eq(sent.map((s) => s.channel), ["other-channel"], "another channel passes untouched");
  ipc.send(STARTUP_SNAPSHOT_CHANNEL, { html: "<div class=\"workspace\">plain</div>", layout: "{}" }, true);
  eq(sent.length, 2, "a snapshot without a secure screen is sent");
  eq((sent[1].args[0] as any).html, "<div class=\"workspace\">plain</div>", "unchanged");
  eq(sent[1].args[1], true, "with its other arguments");
  ipc.send(STARTUP_SNAPSHOT_CHANNEL, { html: "<div class=\"stashpad-secure-view\">SECRET</div>" }, false);
  eq(sent.length, 2, "a snapshot with a secure screen that can't be scrubbed is NOT sent");
  ipc.send(STARTUP_SNAPSHOT_CHANNEL, { other: "<div class=\"stashpad-secure-view\">SECRET</div>" });
  eq(sent.length, 2, "nor one in a shape it doesn't know that holds a secure screen");
  ipc.send(STARTUP_SNAPSHOT_CHANNEL, { other: "plain" });
  eq(sent.length, 3, "an unknown shape without one passes");
  undo!();
  assert(ipc.send === orig, "undo puts send back");
  eq(installSnapshotScrub(null), null, "no IPC (a phone): nothing to wrap");
}

// Review: another plugin that restores its saved `send` drops our wrapper;
// before each snapshot (beforeunload / focuschange, capture phase) a private
// probe checks a wrapper of ours is still in the chain, and only if not is
// one put back on top.
const fakeWin = () => {
  const listeners = new Map<string, ((e?: unknown) => void)[]>();
  const win = {
    addEventListener: (t: string, fn: (e?: unknown) => void) => { listeners.set(t, [...(listeners.get(t) ?? []), fn]); },
    removeEventListener: (t: string, fn: (e?: unknown) => void) => { listeners.set(t, (listeners.get(t) ?? []).filter((f) => f !== fn)); },
  } as any;
  const fire = (t: string) => { for (const fn of listeners.get(t) ?? []) fn(); };
  return { win, listeners, fire };
};
const SECRET_SNAPSHOT = { html: "<div class=\"stashpad-secure-view\">SECRET</div>" };
{
  const sent: string[] = [];
  const ipc = { send(channel: string, ..._args: unknown[]) { sent.push(channel); } };
  const { win, listeners, fire } = fakeWin();
  const base = ipc.send;
  const undo = installSnapshotScrub(ipc, win)!;
  ipc.send = base;                                     // another plugin "restores" send
  fire("focuschange");
  assert(ipc.send !== base, "focuschange puts a wrapper back");
  ipc.send(STARTUP_SNAPSHOT_CHANNEL, SECRET_SNAPSHOT);
  eq(sent.filter((c) => c === STARTUP_SNAPSHOT_CHANNEL).length, 0, "and a secure snapshot is held back again");
  ipc.send = base;
  fire("beforeunload");
  assert(ipc.send !== base, "beforeunload does too");
  const before = ipc.send;
  const probesBefore = sent.filter((c) => c.startsWith("stashpad-snapshot-probe:")).length;
  fire("focuschange");
  assert(ipc.send === before, "already in place: not wrapped again");
  eq(sent.filter((c) => c.startsWith("stashpad-snapshot-probe:")).length, probesBefore, "its probe is answered (swallowed), never sent on");
  undo();
  eq([(listeners.get("focuschange") ?? []).length, (listeners.get("beforeunload") ?? []).length], [0, 0], "undo removes its listeners");
  assert(ipc.send === base, "undo puts back what the top wrapper wrapped");
}
// Review (final round), case A: plugin X wrapped before us, then is turned
// off and restores the true original; we re-wrap over that; on our undo, the
// true original comes back, never X's stale wrapper.
{
  const calls: string[] = [];
  const O = function (channel: string) { calls.push(`O:${channel}`); };
  const ipc: { send: (c: string, ...a: unknown[]) => void } = { send: O };
  const XW = function (this: unknown, channel: string, ...a: unknown[]) { calls.push(`X:${channel}`); return O.apply(this, [channel, ...a] as [string]); };
  ipc.send = XW;                                       // X loads first
  const { win, fire } = fakeWin();
  const undo = installSnapshotScrub(ipc, win)!;
  ipc.send = O;                                        // X is turned off and restores O
  fire("focuschange");                                 // ours goes back on top of O
  undo();
  assert(ipc.send === O, "undo restores O, not X's stale wrapper");
}
// Case B: plugin X wraps after us; a focus change doesn't re-wrap (our probe
// is answered through X); our undo leaves X in place.
{
  const O = function (_c: string) { /* main process */ };
  const ipc: { send: (c: string, ...a: unknown[]) => void } = { send: O };
  const { win, fire } = fakeWin();
  const undo = installSnapshotScrub(ipc, win)!;
  const ours = ipc.send;
  let xRan = 0;
  const XW = function (this: unknown, channel: string, ...a: unknown[]) { xRan++; return ours.apply(this, [channel, ...a]); };
  ipc.send = XW;
  fire("focuschange");
  assert(ipc.send === XW, "X stays on top: no second wrapper of ours");
  ipc.send("render-menu");
  assert(xRan > 0, "X still runs");
  undo();
  assert(ipc.send === XW, "our undo doesn't cut X out (ours stays under it, still only scrubbing)");
}
// Two plugins that both keep themselves on top don't grow the chain: Y
// re-wraps whenever it isn't on top; ours only when its probe isn't answered.
{
  const O = function (_c: string) { /* main process */ };
  const ipc: { send: (c: string, ...a: unknown[]) => void } = { send: O };
  const { win, fire } = fakeWin();
  installSnapshotScrub(ipc, win);
  let yLayers = 0;
  const yTop = new Set<unknown>();
  const yEnsure = () => {
    if (yTop.has(ipc.send)) return;
    const inner = ipc.send;
    const w = function (this: unknown, c: string, ...a: unknown[]) { return inner.apply(this, [c, ...a]); };
    yTop.add(w); yLayers++;
    ipc.send = w;
  };
  yEnsure();
  for (let i = 0; i < 50; i++) { fire("focuschange"); yEnsure(); }
  eq(yLayers, 1, "no ping-pong: Y wrapped once, ours never again");
}
// Review (probe rounds). A keep-on-top plugin Y and Stashpad, with Y either
// throwing on an empty call or swallowing every probe.
const keepOnTop = (ipc: { send: (c: string, ...a: unknown[]) => void }, behave: (c: string, a: unknown[]) => "pass" | "throw" | "swallow") => {
  let layers = 0;
  const top = new Set<unknown>();
  const ensure = () => {
    if (top.has(ipc.send)) return;
    const inner = ipc.send;
    const w = function (this: unknown, c: string, ...a: unknown[]) {
      const b = behave(c, a);
      if (b === "throw") throw new Error("no payload");
      if (b === "swallow") return;
      return inner.apply(this, [c, ...a]);
    };
    top.add(w); layers++;
    ipc.send = w;
  };
  return { ensure, layers: () => layers };
};
// Y throws on a message without a payload: the probe carries one, so it goes
// through; nothing piles up, the guard is never lost.
{
  const sent: string[] = [];
  const O = function (c: string, ...a: unknown[]) { sent.push(`${c}:${JSON.stringify(a[0] ?? null)}`); };
  const ipc: { send: (c: string, ...a: unknown[]) => void } = { send: O };
  const { win, fire } = fakeWin();
  let unguarded = 0;
  installSnapshotScrub(ipc, win, { onUnguarded: () => { unguarded++; } });
  const y = keepOnTop(ipc, (_c, a) => (a.length === 0 ? "throw" : "pass"));
  y.ensure();
  for (let i = 0; i < 50; i++) { fire("focuschange"); y.ensure(); }
  eq([y.layers(), unguarded], [1, 0], "Y wrapped once; the probe got through every time");
  ipc.send(STARTUP_SNAPSHOT_CHANNEL, SECRET_SNAPSHOT);
  eq(sent.filter((s) => s.startsWith(STARTUP_SNAPSHOT_CHANNEL)).length, 0, "a secure snapshot is held back");
}
// Y swallows every probe: the re-wraps stop at the cap, and from then on the
// guard can't be confirmed: onUnguarded runs (fail closed). Nothing piles up.
{
  const O = function (_c: string) { /* main process */ };
  const ipc: { send: (c: string, ...a: unknown[]) => void } = { send: O };
  const { win, fire } = fakeWin();
  let unguarded = 0;
  installSnapshotScrub(ipc, win, { onUnguarded: () => { unguarded++; } });
  const y = keepOnTop(ipc, (c) => (c.startsWith("stashpad-snapshot-probe:") ? "swallow" : "pass"));
  y.ensure();
  for (let i = 0; i < 50; i++) { fire("focuschange"); y.ensure(); }
  assert(y.layers() <= 1 + MAX_REWRAPS, `Y's layers stop at the cap (${y.layers()})`);
  assert(unguarded > 0, "past the cap, onUnguarded runs before the snapshot");
}
// Review (cap round), scenario 2: a plain restorer that puts back the original
// before every focus change: re-wrapped every time (a restore is never
// capped); every snapshot held back; never unguarded.
{
  const sent: string[] = [];
  const O = function (c: string, ...a: unknown[]) { sent.push(`${c}:${JSON.stringify(a[0] ?? null)}`); };
  const ipc: { send: (c: string, ...a: unknown[]) => void } = { send: O };
  const { win, fire } = fakeWin();
  let unguarded = 0;
  installSnapshotScrub(ipc, win, { onUnguarded: () => { unguarded++; } });
  for (let i = 0; i < 20; i++) {
    ipc.send = O;                                      // restored
    fire("focuschange");
    ipc.send(STARTUP_SNAPSHOT_CHANNEL, SECRET_SNAPSHOT);
  }
  eq([sent.filter((s) => s.startsWith(STARTUP_SNAPSHOT_CHANNEL)).length, unguarded], [0, 0], "20 restores: every snapshot held back, never unguarded");
}
// Scenario 1: Y (loaded first, saved O) swallows probes until the cap is
// spent, then is turned off and puts back O, which Stashpad never wrapped:
// fail closed (onUnguarded) rather than a raw snapshot.
{
  const O = function (_c: string) { /* main process */ };
  const ipc: { send: (c: string, ...a: unknown[]) => void } = { send: O };
  let swallowing = true;
  const y = keepOnTop(ipc, (c) => (swallowing && c.startsWith("stashpad-snapshot-probe:") ? "swallow" : "pass"));
  y.ensure();                                          // Y first
  const { win, fire } = fakeWin();
  let unguarded = 0;
  installSnapshotScrub(ipc, win, { onUnguarded: () => { unguarded++; } });
  for (let i = 0; i < 10; i++) { fire("focuschange"); y.ensure(); }
  const before = unguarded;
  swallowing = false;
  ipc.send = O;                                        // Y turned off: restores O
  fire("focuschange");
  assert(unguarded > before || (ipc.send !== O), "after the restore: either re-wrapped (guarded) or onUnguarded ran");
}
// Review (fail-closed round): a keep-on-top plugin busy on every other focus
// change (some probes answered, some not) used to grow the chain forever
// (the count reset on every answer). Now the count is for the whole run: the
// chain stops growing and the guard fails closed for good (sticky).
{
  const O = function (_c: string) { /* main process */ };
  const ipc: { send: (c: string, ...a: unknown[]) => void } = { send: O };
  const { win, fire } = fakeWin();
  let unguarded = 0;
  installSnapshotScrub(ipc, win, { onUnguarded: () => { unguarded++; } });
  let busy = false;
  const y = keepOnTop(ipc, (c) => (busy && c.startsWith("stashpad-snapshot-probe:") ? "swallow" : "pass"));
  y.ensure();
  for (let i = 0; i < 200; i++) { busy = i % 2 === 0; fire("focuschange"); y.ensure(); }
  assert(y.layers() <= 1 + MAX_REWRAPS, `the chain stops growing (${y.layers()} layers)`);
  assert(unguarded > 0, "and the guard failed closed");
  const n = unguarded;
  busy = false;
  fire("focuschange");
  eq(unguarded, n + 1, "sticky: every later snapshot runs onUnguarded too");
}
// One more restore than the limit allows: fails closed (never a raw snapshot).
{
  const sent: string[] = [];
  const O = function (c: string, ...a: unknown[]) { sent.push(`${c}:${JSON.stringify(a[0] ?? null)}`); };
  const ipc: { send: (c: string, ...a: unknown[]) => void } = { send: O };
  const { win, fire } = fakeWin();
  let unguarded = 0;
  installSnapshotScrub(ipc, win, { onUnguarded: () => { unguarded++; } });
  for (let i = 0; i < MAX_REWRAPS + 1; i++) { ipc.send = O; fire("focuschange"); }
  eq(unguarded, 1, `restore number ${MAX_REWRAPS + 1}: onUnguarded (the plugin blanks secure screens and locks)`);
}
