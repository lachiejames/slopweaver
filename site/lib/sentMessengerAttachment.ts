/**
 * A sent message's attachments, read back for display: the words the owner typed, and one tile per file they
 * attached. The owner's measured complaint: the files look good before the send and like a block of text after it,
 * because the bubble drew the line each kept file adds to the message (`messengerAttachmentLine`) verbatim.
 *
 * Display only. The line still reaches the thinking model, which reads the file by it, and the call file keeps it,
 * byte for byte; this only decides what a finished owner bubble draws. Pure.
 *
 * Strict on purpose, so the owner's own words are never eaten: only a run of whole lines in exactly the producer's
 * shape at the very END of the message counts, after exactly the producer's blank-line separator, each naming a path
 * in the store's own shape whose last part is the file's name (the only path the producer ever writes), so a
 * look-alike line typed or pasted mid-message, or one naming any other path, stays words. Residue, stated: an exact
 * producer-shaped line naming a store-shaped path, typed by the owner themselves at the end, is indistinguishable
 * from a real one, since the call file records no provenance for it.
 */

/** One file a sent message carried, as its tile draws it. */
export interface SentAttachment {
  readonly kind: "picture" | "text";
  readonly name: string;
  /** The size as the line said it (`fileSizeLabel`), since the line keeps no byte count. */
  readonly size: string;
  /** The console's address for a picture; absent for a text file, which the route never serves. */
  readonly src?: string;
}

/** A sent owner message: what they typed, and the files it carried in their order. */
export interface SentMessage {
  readonly words: string;
  readonly attachments: readonly SentAttachment[];
}

/** One JSON string, escapes included. */
const JSON_STRING = String.raw`"(?:[^"\\]|\\.)*"`;

/**
 * Exactly the sizes `fileSizeLabel` writes: whole bytes under a kilobyte, one decimal under ten of a unit, a whole
 * number at ten or more.
 */
const SIZE_LABEL = String.raw`(?:0|[1-9][0-9]*) B|[0-9]\.[0-9] [KMG]B|[1-9][0-9]+ [KMG]B`;

/** Exactly the line `messengerAttachmentLine` writes. */
const ATTACHMENT_LINE = new RegExp(
  String.raw`^\[Attached: (${JSON_STRING}), (a picture|a text file) of (${SIZE_LABEL}), saved at (${JSON_STRING})\. Read it with file_read\.\]$`,
  "u",
);

/**
 * Where `src/talk/attachmentStore.ts` keeps a file: `…/talk/attachments/<v4 uuid>/<name>`. A line naming any other
 * path is not the producer's. The suffix picks the route's address; the whole path rides along as `at`, and the route
 * answers only when `at` resolves to the very file it opened under the console's own store, so a picture under
 * another home draws a tile whose thumbnail never loads.
 */
const KEPT_PATH =
  /\/talk\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/([^/]+)$/u;

/**
 * One JSON string field, read back to the string it quoted, only when it is spelled exactly as `JSON.stringify` spells
 * that string, as the producer writes it: `"a.txt"` decodes to a name the producer would have written `"a.txt"`.
 *
 * @param quoted the field as the line wrote it, quotes included
 * @returns the string, or `undefined` when it does not parse to one or is not the producer's spelling of it
 */
function unquoted({ quoted }: { quoted: string }): string | undefined {
  try {
    const value: unknown = JSON.parse(quoted);
    return typeof value === "string" && JSON.stringify(value) === quoted ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The store directory a kept file sits in: only a path exactly in the store's shape whose last part is the file's own
 * name, never a name with a slash, a backslash or a dot segment, none of which the store keeps.
 *
 * @param path the absolute path the line named
 * @param name the file's name the line named
 * @returns the directory's id, or `undefined` when the path is not one the producer writes
 */
function keptId({ path, name }: { path: string; name: string }): string | undefined {
  const match = KEPT_PATH.exec(path);
  if (match === null || match[2] !== name || name === "." || name === ".." || name.includes("\\")) {
    return undefined;
  }
  return match[1];
}

/**
 * One line read as an attachment, or `undefined` when it is not exactly the producer's line.
 *
 * @param line one line of the message
 * @returns the tile it draws
 */
function attachmentOf({ line }: { line: string }): SentAttachment | undefined {
  const match = ATTACHMENT_LINE.exec(line);
  if (match === null) {
    return undefined;
  }
  const name = unquoted({ quoted: match[1] });
  const path = unquoted({ quoted: match[4] });
  if (name === undefined || path === undefined) {
    return undefined;
  }
  const id = keptId({ name, path });
  if (id === undefined) {
    return undefined;
  }
  const size = match[3];
  if (match[2] !== "a picture") {
    return { kind: "text", name, size };
  }
  const src = `/api/talk/attachment/${id}/${encodeURIComponent(name)}?at=${encodeURIComponent(path)}`;
  return { kind: "picture", name, size, src };
}

/**
 * A sent owner message split into the words they typed and the files it carried: the run of attachment lines at its
 * end, taken only when the producer's blank line stands before it or nothing was typed at all. Anything else is the
 * owner's words, whole.
 *
 * @param text the owner's message as it was sent and recorded
 * @returns the words and the files, in their order
 */
export function sentMessageOf({ text }: { text: string }): SentMessage {
  const lines = text.split("\n");
  const attachments: SentAttachment[] = [];
  let at = lines.length;
  while (at > 0) {
    const tile = attachmentOf({ line: lines[at - 1] });
    if (tile === undefined) {
      break;
    }
    attachments.unshift(tile);
    at -= 1;
  }
  if (attachments.length === 0) {
    return { attachments, words: text };
  }
  if (at === 0) {
    return { attachments, words: "" };
  }
  // `messengerMessageOf` joins the typed words to the lines with one blank line; without it this is not its shape.
  if (at < 2 || lines[at - 1] !== "") {
    return { attachments: [], words: text };
  }
  return { attachments, words: lines.slice(0, at - 1).join("\n") };
}
