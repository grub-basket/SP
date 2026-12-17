// Run via `node scripts/tests/run.mjs`.
// 0.658.2 (TODO L8): a note embedded with ![[Some note]] isn't an attachment,
// so a delete with "also delete attachments" or a cross-folder cut doesn't
// trash it with the note that showed it.
import { countsAsAttachment, inAttachmentsFolder } from "../../src/stash-package";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

__eq(countsAsAttachment("F/_attachments/pic.png"), true, "image in _attachments");
__eq(countsAsAttachment("elsewhere/pic.png"), true, "image anywhere: still an attachment, as before");
__eq(countsAsAttachment("F/doc.pdf"), true, "pdf");
__eq(countsAsAttachment("F/Some note.md"), false, "an embedded note in the folder isn't trashed");
__eq(countsAsAttachment("Other/Notes/Some note.MD"), false, "an embedded note elsewhere, any case");
__eq(countsAsAttachment("F/_attachments/dropped.md"), true, "a dropped .md kept as an attachment is one");
__eq(countsAsAttachment("F/_attachments/sub/dropped.md"), true, "deeper inside _attachments");
__eq(countsAsAttachment("_attachments/x.md"), true, "vault-root _attachments");
__eq(countsAsAttachment("F/my_attachments/x.md"), false, "a folder only ending in _attachments isn't one");
__eq(countsAsAttachment("F/_attachments.md"), false, "a note named _attachments isn't in the folder");
// 0.678.1 (RL-4): canvases and bases are documents too.
for (const ext of ["canvas", "base", "CANVAS"]) {
  __eq(countsAsAttachment(`F/Board.${ext}`), false, `an embedded .${ext} isn't trashed, bundled or moved`);
  __eq(countsAsAttachment(`F/_attachments/Board.${ext}`), true, `a .${ext} kept in _attachments is an attachment`);
}
__eq(countsAsAttachment("F/Board.canvas.png"), true, "only the last extension counts");
__eq(inAttachmentsFolder("_attachments"), false, "the folder itself has no parent _attachments");
