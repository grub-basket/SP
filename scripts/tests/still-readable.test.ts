/* 0.678.2: the one message about canvases and bases that encrypting left readable. */
import { StillReadableNotice, stillReadableLine } from "../../src/still-readable";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const said: string[] = [];
let next = 1;
const timers = new Map<number, () => void>();
const n = new StillReadableNotice((m) => said.push(m), (fn) => { timers.set(next, fn); return next++; }, (id) => { timers.delete(id); });
const quiet = (): void => { const run = [...timers.values()]; timers.clear(); run.forEach((f) => f()); };

n.add([]);
__eq([timers.size, said.length], [0, 0], "nothing left readable: nothing said");
n.add(["a.canvas"]); n.add(["b.base", "a.canvas"]);
const waiting = [...timers.keys()][0];
n.add([]);
__eq(timers.has(waiting), false, "a note with none in it puts the message off too");
__eq([timers.size, said.length], [1, 0], "a run over many notes waits");
quiet();
__eq(said, [stillReadableLine(2)], "and says it once, each file counted once");
n.add(["a.canvas"]); quiet();
__eq([timers.size, said.length], [0, 1], "a note that locks again isn't told about again");
n.add(["a.canvas", "c.canvas"]); quiet();
__eq(said[1], stillReadableLine(1), "a new one is");
n.add(["d.canvas"]); n.stop(); quiet();
__eq(said.length, 2, "nothing after the plugin unloads");
__eq([stillReadableLine(0), stillReadableLine(1).startsWith("A canvas"), stillReadableLine(3).startsWith("3 canvases")], ["", true, true], "the words");
__eq(stillReadableLine(1).includes("a.canvas"), false, "no names: the message is kept");
