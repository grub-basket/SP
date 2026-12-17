import { TFile, type App } from "obsidian";
import { readId } from "./id-service";
import { readNote } from "./note-read";
import { notify } from "./notify";
import { inSecureFolder } from "./secure-write-guard";
import { applyCarryFm, carriedBy, childMoves, finishedAhead, parseChildRule, repeatsItself, revertCarryFm } from "./repeat-children-rules";
import { writeOwnProps } from "./own-props-write";

/* 0.687.1 (RL-2): the file half of repeat-children-rules.ts. */

type Fm = Record<string, unknown>;
/** What was changed this session, by `<task id>|<step>` (see Carried): a tick taken back at once
 *  comes before the metadata cache knows of the change. */
const carriedNow = new Map<string, Set<string>>();

/** The notes next to the task. One the cache hasn't read yet (a copy made a moment
 *  ago) is read from the file. */
async function notesBy(app: App, src: TFile): Promise<{ file: TFile; fm: Fm }[]> {
  const out: { file: TFile; fm: Fm }[] = [];
  for (const f of src.parent?.children ?? []) {
    if (!(f instanceof TFile) || f.extension !== "md" || f.path === src.path) continue;
    const cache = app.metadataCache.getFileCache(f);
    const fm = cache ? cache.frontmatter as Fm | undefined : (await readNote(app, f))?.fm;
    if (fm) out.push({ file: f, fm });
  }
  return out;
}

/** Do what the task's rule says to the notes under it. `to`: the next one's id, or
 *  null when the same note went on to its next date (nothing moves then). One note
 *  that can't be written is left as it was, and the user is told. */
export async function carryChildren(app: App, src: TFile, srcId: string, o: { rule: string; dueBefore: string | null; dueNext: string | null; to: string | null }): Promise<void> {
  if (inSecureFolder(src.path)) return;
  const rule = parseChildRule(o.rule), all = await notesBy(app, src), step = o.to ?? o.dueBefore ?? "";
  const under = new Map<string, typeof all>();
  for (const n of all) { const p = readId(n.fm.parent); if (p) under.set(p, [...(under.get(p) ?? []), n]); }
  const key = `${srcId}|${step}`, done = carriedNow.get(key) ?? new Set<string>();
  carriedNow.set(key, done);
  const seen = new Set<string>([srcId]);
  let failed = 0;
  const visit = async (id: string, top: boolean): Promise<void> => {
    for (const { file, fm: cached } of under.get(id) ?? []) {
      const nid = readId(cached.id);
      if (!nid || seen.has(nid)) continue;
      seen.add(nid);
      const n = { file, fm: (await readNote(app, file))?.fm ?? cached }; // ticked a moment ago
      const ahead = finishedAhead(n.fm, srcId, step);
      const moves = top && o.to != null && (ahead || childMoves(rule, n.fm));
      if (top && o.to != null && !moves) continue; // stays with the finished one, as it is
      if (moves || (rule.reopen && n.fm.completed === true && !ahead)) {
        try {
          await writeOwnProps(app, n.file, (fm: Fm) => {
            if (readId(fm.parent) !== id) return; // moved meanwhile
            applyCarryFm(fm, { from: srcId, step, dueBefore: o.dueBefore, dueNext: o.dueNext, moves, reopen: rule.reopen });
          });
          done.add(n.file.path);
        } catch (e) { failed++; console.warn("[Stashpad] couldn't carry a note over to the next occurrence", n.file.path, e); continue; }
      }
      if (!repeatsItself(n.fm)) await visit(nid, false);
    }
  };
  await visit(srcId, true);
  if (failed > 0) notify(`${failed === 1 ? "A note" : `${failed} notes`} under the repeating task couldn't be updated for its next time.`, { kind: "error" });
}

/** Take that back for one time of the task: `step` is the next one's id, or the due
 *  the same note had. Returns how many notes couldn't be written. */
export async function uncarryChildren(app: App, src: TFile, srcId: string, step: string): Promise<number> {
  const key = `${srcId}|${step}`;
  let failed = 0;
  const files = new Set<TFile>();
  for (const p of carriedNow.get(key) ?? []) { const f = app.vault.getAbstractFileByPath(p); if (f instanceof TFile) files.add(f); }
  for (const n of await notesBy(app, src)) if (carriedBy(n.fm, srcId, step)) files.add(n.file);
  carriedNow.delete(key);
  for (const f of files) {
    try { await writeOwnProps(app, f, (fm: Fm) => revertCarryFm(fm, srcId, step)); }
    catch (e) { failed++; console.warn("[Stashpad] couldn't put a note back under its task", f.path, e); }
  }
  return failed;
}
