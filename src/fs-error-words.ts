// Continuous review, phase 1 round 2 (fourth and fifth fix reviews): a raw
// file-system error names the file and its full path ("EACCES: permission
// denied, open '/Users/…/tax-return.pdf'"), and notices showed it whole. These
// keep the error code for the notice; the full error goes to the console.

/** The error's file-system code ("EACCES"), if it has one. */
// Seventh fix review of round 2: only real system error codes. Any
// all-capital word starting with E matched, so a folder named "ESTATE" in a
// message of another format (not Node's) showed in the notice as the code.
// Tenth fix review: and Node's "UNKNOWN" (Windows, often a cloud placeholder
// file), which doesn't start with E.
// Confirming review of round 2: every libuv / POSIX code Node reports (it
// had 26, so an ENXIO on a network drive kept its whole path). Confirming
// review 7: the rest of Node's map (E2BIG, ENONET, EUNATCH, the network and
// EAI_* ones); a unit test checks the list against util.getSystemErrorMap.
// Confirming review 9: except "EOF" (a stream code, never a file error, and a
// common word in titles: "EOF: wrap up, send 'report'" lost its words).
const FS_CODES = new Set([
  "UNKNOWN", "EACCES", "EPERM", "ENOENT", "EBUSY", "ENOSPC", "EEXIST", "EISDIR", "ENOTDIR", "ENOTEMPTY",
  "EMFILE", "ENFILE", "EROFS", "EXDEV", "EIO", "EINVAL", "ENAMETOOLONG", "ELOOP", "EAGAIN", "ETIMEDOUT",
  "ECANCELED", "EFBIG", "EDQUOT", "ETXTBSY", "ECONNRESET", "ENOTSUP", "EOPNOTSUPP", "ENOTCONN", "EILSEQ",
  "ENXIO", "ENODEV", "EINTR", "ENOSYS", "EBADF", "EMLINK", "ENOMEM", "ESTALE", "EOVERFLOW", "ESPIPE",
  "EFAULT", "EDEADLK", "ERANGE", "EPIPE", "ENOTTY", "EFTYPE", "ENODATA", "ENOBUFS", "EHOSTDOWN",
  "EHOSTUNREACH", "ENETDOWN", "ENETUNREACH", "ECONNREFUSED", "ECONNABORTED", "EREMOTEIO", "ESRCH",
  "EALREADY", "EPROTO", "ESHUTDOWN", "ECHARSET",
  "E2BIG", "EADDRINUSE", "EADDRNOTAVAIL", "EAFNOSUPPORT", "EDESTADDRREQ", "EISCONN", "EMSGSIZE", "ENONET",
  "ENOPROTOOPT", "ENOTSOCK", "EPROTONOSUPPORT", "EPROTOTYPE", "ESOCKTNOSUPPORT", "EUNATCH", "ENOEXEC",
  "EAI_ADDRFAMILY", "EAI_AGAIN", "EAI_BADFLAGS", "EAI_BADHINTS", "EAI_CANCELED", "EAI_FAIL", "EAI_FAMILY",
  "EAI_MEMORY", "EAI_NODATA", "EAI_NONAME", "EAI_OVERFLOW", "EAI_PROTOCOL", "EAI_SERVICE", "EAI_SOCKTYPE",
]);

export function fsErrorCode(e: unknown): string | null {
  const c = (e as { code?: unknown } | null)?.code;
  // Confirming review: an error with its own `.code` is never read for one
  // (an unlisted code fell through to the message, where a folder named
  // "EIO" in the path became the code).
  if (typeof c === "string") return FS_CODES.has(c) ? c : null;
  for (const m of (e instanceof Error ? e.message : "").matchAll(/\b(E[A-Z]{2,})\b/g)) if (FS_CODES.has(m[1])) return m[1];
  return null;
}

/** An error that looks like a file system one (a code, or a path in its
 *  message): its words name a file, so a notice never shows them. The
 *  plugin's own refusals have neither and keep their words. */
export function fsLikeError(e: unknown): boolean {
  return e instanceof Error && (fsErrorCode(e) !== null || /[\\/]/.test(e.message) || typeof (e as { code?: unknown }).code === "string");
}

/** " (EBUSY: in use by another app, such as a sync client?)" and the like,
 *  or "" without a code. */
export function fsCodeWords(e: unknown): string {
  const code = fsErrorCode(e);
  if (!code) return "";
  if (code === "EBUSY") return ` (${code}: in use by another app, such as a sync client?)`;
  if (code === "ENOSPC") return ` (${code}: the disk is full)`;
  if (code === "EACCES" || code === "EPERM") return ` (${code}: not allowed to)`;
  if (code === "ENOENT") return ` (${code}: it's gone)`;
  return ` (${code})`;
}

/** 0.672.1: an error's words in brackets after a message about one note, or "".
 *  A file-system error gives only its code; so does any error about a `covered`
 *  note, as the words can hold its name or its properties (a YAML error does). */
export function errorWords(e: unknown, covered: boolean): string {
  if (covered || fsLikeError(e)) return fsCodeWords(e);
  const words = e instanceof Error ? e.message : String(e ?? "");
  return words ? ` (${words})` : "";
}

/** A message with a raw Node file-system error in it ("EBUSY: resource busy
 *  or locked, unlink '/path'", "EXDEV: …, rename 'a' -> 'b'") cut down to its
 *  code. Every notice goes through this (notify), so an error a caller passed
 *  on whole still never shows a path. Sixth fix review: everything from the
 *  quoted path to the end of the line goes (a path may itself hold an
 *  apostrophe, "Bob's receipt.pdf", and stopping at it showed the rest). */
// Tenth fix review: only a real code. Every notice goes through this, and
// "ETA: Friday, ask 'Sam' first" as a note title cut "Locked “…”" short.
// Confirming review of round 2: the path ends at its LAST quote followed by
// punctuation, a space or the end, so the caller's text after the error
// ("… '/x/S'. Save the key before closing.") stays. An apostrophe inside the
// path ("Bob's receipt.pdf") isn't followed by a space, so it doesn't end it
// early. No such quote (a cut-off message): to the end of the line, as before.
// Confirming review 2: only real codes START a match (a title shaped like an
// error, "ETA: Friday, ask 'Sam' …", used up the rest of the line, so a real
// error after it kept its path), and the path's end may also be followed by
// a closing quote, bracket, dash or ellipsis (it fell back to an earlier
// quote and showed the destination path). Where the caller's own words after
// the error hold "' " (a name like "Jones' house"), more than the path goes:
// words lost, never a path shown.
// Confirming review 3: the end is the last quote NOT followed by a letter or
// digit (an apostrophe inside a word, "Bob's", "couldn't", is followed by
// one): any other character after the path's quote (a backtick, a hyphen, a
// star) fell back to an earlier quote and showed the destination path.
// Confirming review 4: and Node's "Unknown system error -70" (EDQUOT,
// ESTALE and others libuv has no name for), which has no code to list.
const STRIP_RE = new RegExp(
  `\\b(${[...FS_CODES].join("|")}|Unknown system error -\\d+): [^,\\n]*, [a-z]+ '(?:[^\\n]*'(?=[^\\p{L}\\p{N}]|$)|[^\\n]*)`, "gu");
export function stripFsDetail(message: string): string {
  // Confirming review 4: a non-string (a thrown non-Error's undefined
  // message) must not throw inside a catch block.
  if (typeof message !== "string") return String(message ?? "");
  return message.replace(STRIP_RE, (_all, code: string) => code);
}
