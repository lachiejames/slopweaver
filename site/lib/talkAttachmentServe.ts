/**
 * Serving one picture the owner attached in the Messenger back to their own sent bubble — the effectful half of
 * `/api/talk/attachment/<id>/<name>`, taking the home and the store as arguments so a test can hand it throwaway ones.
 *
 * The owner's complaint was that a file looked good before the send and like a block of text after it. The bubble now
 * draws the file's tile (`./sentMessengerAttachment.ts`), and this is what lets it draw the picture itself. The file was
 * kept by `slopweaver talk attach` (`src/talk/attachmentStore.ts`) at `<store>/<uuid>/<name>`, owner-only.
 *
 * What makes this safe to serve from the console, the draft-media route's checks (`./draftMediaServe.ts`) kept:
 *
 * - **No request can spell a path.** The id must be a lowercase v4 UUID and the name one segment: no slash, no
 *   backslash, no dot segment, no NUL, at most the store's 240 UTF-8 bytes. Only those two are joined, under the store.
 * - **Nothing outside the store is read.** No directory between the home and the file may be a link, and the file
 *   is opened `O_NOFOLLOW`, must be a regular file, and is refused on its size before a byte is read. After the
 *   open, the path is resolved again: its real spelling must be the home's own with no link below it, inside the
 *   store, holding the very file opened, so a directory swapped for a link between those checks and the open is
 *   refused too, the store itself included.
 * - **Only the file the message named.** The request carries the line's own path as `?at=`, and it must resolve to
 *   the same file, so a line naming a path under another home, which shares only the suffix, draws no picture.
 * - **Pictures only, typed by their bytes.** A PNG, JPEG or WebP — the three the store accepts as pictures
 *   (`src/talk/imageSniff.ts`) — is answered with `nosniff` and a sandbox policy; a text file, or anything else, is not.
 *
 * Every failure is the same plain 404, so the page branches on nothing but whether it drew.
 *
 * Residue, stated: a process swapping a directory under the home for a link and back, timed between each of those
 * separate checks, can still have an outside picture served. Node opens no file relative to a held directory, so the
 * checks cannot pin the path between them. Such a process runs as the owner with write access to the home, so it
 * could probably already copy that picture into the store and have it served anyway.
 */
import { constants, type Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { directoriesBelow, inlineMediaTypeOf } from "./draftMediaServe";
import { MESSENGER_ATTACH_PICTURE_MAX_BYTES } from "./messengerAttachment";

/** The directory id the store mints: a lowercase v4 UUID. */
const STORE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The longest name the store keeps, in UTF-8 bytes (`src/talk/attachment.ts`). */
const NAME_MAX_BYTES = 240;

/** The picture types the store keeps, of those the draft-media sniff names. */
const PICTURE_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * The kept file one request names, or `undefined` when the id or the name could spell anything but one file in one
 * store directory.
 *
 * @param store the Messenger attachment store
 * @param id the directory the store minted
 * @param name the file's name inside it
 * @returns the absolute path, or `undefined`
 */
export function talkAttachmentPath({
  store,
  id,
  name,
}: {
  store: string;
  id: string;
  name: string;
}): string | undefined {
  const nameUnsafe =
    name === "" ||
    name === "." ||
    name === ".." ||
    /[/\\\0]/u.test(name) ||
    Buffer.byteLength(name, "utf8") > NAME_MAX_BYTES;
  if (!STORE_ID.test(id) || nameUnsafe) {
    return undefined;
  }
  return join(store, id, name);
}

/**
 * The same plain 404 for every failure.
 *
 * @returns the response
 */
function notServed(): Response {
  return new Response("no such attachment", {
    headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
    status: 404,
  });
}

/**
 * Whether the file a handle holds is still the one at `path` with no link below the home, inside the store, and the
 * same file the message's line named. Checked AFTER the open, because a directory swapped for a link between the
 * per-directory checks and the open would otherwise carry the open outside the store. The path's real spelling must
 * be the home's own real spelling with the very segments the route joined, so a link anywhere below the home — the
 * store itself swapped for one included, which moves the store's real path along with the file's — is refused, and a
 * swap back after the open leaves a different file at the path than the one the handle holds.
 * @internal — exported so a unit test can hand it the state such a swap leaves.
 *
 * @param opened the open file's own status
 * @param home the state home, which may itself be a link
 * @param path the file as the route built it
 * @param store the Messenger attachment store
 * @param at the path the attachment line named
 * @returns whether all of them agree
 */
export async function stillTheNamedFile({
  opened,
  home,
  path,
  store,
  at,
}: {
  opened: Stats;
  home: string;
  path: string;
  store: string;
  at: string;
}): Promise<boolean> {
  const real = await realpath(path);
  const unlinked = join(await realpath(home), relative(home, path));
  if (real !== unlinked || !real.startsWith(`${await realpath(store)}${sep}`) || (await realpath(at)) !== real) {
    return false;
  }
  const there = await lstat(real);
  return there.dev === opened.dev && there.ino === opened.ino;
}

/**
 * Read one kept file: no linked directory below the home on the way, the file opened without following a link, a
 * regular file no larger than a picture may be, still the file the line named once the open has happened, its bytes
 * read whole.
 *
 * @param home the state home, which may itself be a link
 * @param store the Messenger attachment store
 * @param path the file, already built from a checked id and name
 * @param at the path the attachment line named
 * @returns the bytes, or `undefined` for any failure
 */
async function readKept({
  home,
  store,
  path,
  at,
}: {
  home: string;
  store: string;
  path: string;
  at: string;
}): Promise<Uint8Array | undefined> {
  try {
    const below = directoriesBelow({ dir: join(path, ".."), top: home });
    if (below.length === 0) {
      return undefined;
    }
    for (const entry of below) {
      if ((await lstat(entry)).isSymbolicLink()) {
        return undefined;
      }
    }
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.size === 0 || stats.size > MESSENGER_ATTACH_PICTURE_MAX_BYTES) {
        return undefined;
      }
      if (!(await stillTheNamedFile({ at, home, opened: stats, path, store }))) {
        return undefined;
      }
      const bytes = await handle.readFile();
      return bytes.length > MESSENGER_ATTACH_PICTURE_MAX_BYTES ? undefined : bytes;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/**
 * Answer one kept picture, or a 404.
 *
 * @param home the state home the store sits under
 * @param store the Messenger attachment store
 * @param id the directory the store minted, as the route read it
 * @param name the file's name, as the route read it
 * @param at the path the message's attachment line named, which must resolve to the same file; `null` when absent
 * @returns the picture's bytes, or a 404
 */
export async function serveTalkAttachment({
  home,
  store,
  id,
  name,
  at,
}: {
  home: string;
  store: string;
  id: string;
  name: string;
  at: string | null;
}): Promise<Response> {
  const path = talkAttachmentPath({ id, name, store });
  if (path === undefined || at === null || !isAbsolute(at)) {
    return notServed();
  }
  const bytes = await readKept({ at, home, path, store });
  if (bytes === undefined) {
    return notServed();
  }
  const type = inlineMediaTypeOf({ bytes });
  if (type === undefined || !PICTURE_TYPES.has(type)) {
    return notServed();
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      // Not content-addressed, so never cached past this view.
      "cache-control": "no-store",
      "content-security-policy": "sandbox; default-src 'none'",
      "content-type": type,
      "x-content-type-options": "nosniff",
    },
    status: 200,
  });
}
