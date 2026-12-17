/* A settings save that fails is tried again by itself, and the person hears
 * about it once, when it lasts (0.693.1, T3217). */
import { SaveRetry } from "../../src/save-retry";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const setup = (): { r: SaveRetry; run: (ms: number) => Promise<void>; say: string[]; tried: number[]; disk: { ok: boolean }; timers: Map<number, unknown> } => {
  let t = 1000, id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>(), say: string[] = [], tried: number[] = [], disk = { ok: false };
  const r: SaveRetry = new SaveRetry({
    save: () => { tried.push(t - 1000); if (disk.ok) { r.landed(); return Promise.resolve(); } r.failed(); return Promise.reject(new Error("EBUSY")); },
    tell: (w) => say.push(w), now: () => t,
    later: (fn, ms) => { timers.set(++id, { at: t + ms, fn }); return id; }, cancel: (n) => { timers.delete(n); },
  });
  const run = async (ms: number): Promise<void> => {
    const end = t + ms;
    for (;;) {
      const next = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); t = next[1].at; next[1].fn(); await tick();
    }
    t = end;
  };
  return { r, run, say, tried, disk, timers };
};

{
  const { r, run, say, tried, disk } = setup();
  r.failed(); r.failed(); r.failed();               // three changes while it's locked: one wait
  await run(8_000);
  __eq([tried, say], [[2_000, 7_000], []], "tried again by itself, and nothing said about a short lock");
  await run(150_000);
  __eq([tried.slice(0, 5), say], [[2_000, 7_000, 22_000, 52_000, 112_000], ["failing"]], "ever slower, and told once");
  disk.ok = true;
  await run(60_000);
  __eq([say, r.waiting], [["failing", "saved"], false], "saved: told, and it rests");
  disk.ok = false; tried.length = 0;
  r.failed();
  await run(3_000);
  __eq([tried.length, say.length], [1, 2], "the next outage starts from the beginning");
}
{
  const { r, run, tried, say, disk } = setup();
  r.failed(); disk.ok = true; r.landed();           // the person's next change saved everything
  await run(100_000);
  __eq([tried, say], [[], []], "another save landed first: no retry, no message");
}
{
  const { r, tried, disk, timers } = setup();
  await r.flush();
  __eq(tried.length, 0, "closing with everything saved writes nothing");
  r.failed(); disk.ok = true;
  await r.flush();
  __eq([tried.length, timers.size], [1, 0], "closing tries once more");
  r.stop(); r.failed();
  __eq(timers.size, 0, "and no timer outlives the plugin");
}
