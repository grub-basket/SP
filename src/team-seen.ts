/* Which notes count as already seen for "a teammate added a note" (0.667.1: out
 * of main.ts). Pure; tests: scripts/tests/notices-lows.test.ts. */
import { readId } from "./id-service";

/** A note is seen by its id, or by being the same file: one whose text wasn't
 *  read yet when the folder was first looked at, or that was given another id
 *  since (a repaired duplicate), is an old note. */
export class TeamSeen<F extends object> {
  private ids = new Set<string>();
  private files = new WeakSet<F>();

  /** Every note already in a folder when it's first looked at. */
  baseline(file: F, id: unknown): void {
    this.files.add(file);
    const read = readId(id);
    if (read) this.ids.add(read);
  }
  /** 0.707.2: notes in locked files. They're old too when an unlock brings them back. */
  baselineIds(ids: Iterable<string>): void { for (const id of ids) this.ids.add(id); }
  /** Looked at and decided on: announced, or not to be (muted, not watched, one's
   *  own). Left out, it was announced after an unmute or a change of identity. */
  add(file: F, id: string): void { this.files.add(file); this.ids.add(id); }

  knows(file: F, id: string): boolean {
    if (!this.ids.has(id) && !this.files.has(file)) return false;
    this.add(file, id);
    return true;
  }
}
