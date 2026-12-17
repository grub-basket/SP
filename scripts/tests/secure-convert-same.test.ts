// 0.669.3 (review lows L386): a locked file whose time a sync tool rewrote is
// still the one converted; one with other bytes isn't.
import { sameLockedFile } from "../../src/secure-convert-run";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
async function run(): Promise<void> {
  let bytes = new Uint8Array([1, 2, 3]), mtime = 100, broken = false, reads = 0;
  const a = {
    stat: async () => ({ mtime, size: bytes.length }),
    readBinary: async () => { reads++; if (broken) throw new Error("EIO"); return bytes.slice().buffer; },
  } as never;
  const sha = "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81";   // of 01 02 03
  __eq([await sameLockedFile(a, "x", "100:3", sha), reads], [true, 0], "untouched: the same, without reading it");
  mtime = 200;
  __eq(await sameLockedFile(a, "x", "100:3", sha), true, "only its time changed: the same");
  __eq(await sameLockedFile(a, "x", "100:3"), false, "no hash recorded: the time decides");
  __eq(await sameLockedFile(a, "x", "100:3", null), false, "nor when it couldn't be read then");
  broken = true;
  __eq(await sameLockedFile(a, "x", "100:3", sha), false, "unreadable now: not taken for the same");
  broken = false; bytes = new Uint8Array([1, 2, 4]);
  __eq(await sameLockedFile(a, "x", "100:3", sha), false, "other bytes: changed");
}
await run();
export {};
