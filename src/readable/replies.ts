import { repliesOf } from "../locked-replies";
import { readId } from "../id-service";
import { replacedFor, secureReplyLine } from "../reply-quotes";
import { encryptable } from "./encryptable";
import { nameFor, openNote } from "./left-notes";
import { leftByLock } from "./rules";
import type { ReadableKind } from "./types";

/** Replies to an encrypted note that stayed readable: the person said "Not now", or
 *  the note was encrypted before 0.709.1 or by a device that had an older Stashpad. */
export const replies: ReadableKind = {
  id: "replies",
  heading: "Replies to encrypted notes",
  why: "The note they answer is encrypted, but the replies can be read.",
  count: (n) => (n === 1 ? "1 reply to an encrypted note" : `${n} replies to encrypted notes`),
  find: async (plugin, look) => {
    // A folder encrypted as a whole doesn't say which notes it holds, nor do some older
    // locked files: the line in the reply says that its note was encrypted.
    const unnamed = look.whole.length > 0 || look.locked.some((l) => l.raw || !l.listed);
    const can = encryptable(plugin);
    return Promise.all(repliesOf(plugin, look)
    // Under a locked note: in the list as a note it left.
    .filter(({ file, ref, state }) => (state.locked || (state.replaced && !state.here && unnamed)) && !/(^|\/)trash\//.test(file.path)
      && !leftByLock({ path: file.path, id: ref.id, parent: readId(plugin.app.metadataCache.getFileCache(file)?.frontmatter?.parent) }, look))
    .map(async ({ file, ref, state, was }) => {
      const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter, { encrypt, note } = await can(ref);
      const notes = [state.replaced ? "" : "It still has the title and first line of the encrypted note.", note ?? ""].filter(Boolean);
      return {
        key: `reply:${file.path}`, size: 1, where: file.parent?.path ?? "", what: nameFor(plugin, file, plugin.isFileObscured(file)),
        mark: `${readId(fm?.replyTo)} ${String(fm?.replyToBlurb)}`,
        open: { label: "Open", run: () => openNote(plugin, ref) },
        ...(encrypt ? { encrypt } : {}),
        ...(notes.length ? { note: notes.join(" ") } : {}),
        ...(state.replaced ? {} : {
          remove: {
            label: "Remove the quote",
            warn: `The title and first line of the encrypted note are replaced with “${secureReplyLine(state.id)}”. They come back when that note is unlocked. What the reply itself says stays as it is.`,
            run: async () => {
              const did = await plugin.replies.takeOut(file, state.id, was, [`${state.near}/`]);
              // The list is made from the index: until that has read the file again, the quote looks like it's still there.
              for (let i = 0; i < 40 && did === "done" && !replacedFor(plugin.app.metadataCache.getFileCache(file)?.frontmatter); i++) await new Promise((r) => window.setTimeout(r, 50));
              return { done: null, changed: "That reply has just changed, so nothing was removed. Look at it again first.", failed: "The quote couldn't be removed." }[did];
            },
          },
        }),
      };
    }));
  },
};
