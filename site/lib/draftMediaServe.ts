/**
 * Serving one parked draft's attached picture to the queue card — the effectful half of `/api/draft-media/<sha256>`,
 * taking the store directory as an argument so a test can hand it a throwaway one.
 *
 * Measured: the owner could not tell what the images were, because the card drew a file icon and a byte size where
 * Slack draws the picture. The bytes are kept, content-addressed, by `slack draft record --media`
 * (`src/admit/slackDraftMediaStore.ts`: `<store>/<sha[0:2]>/<sha256>`, owner-only); this route is what lets the page
 * see them.
 *
 * What makes this safe to serve from the console:
 *
 * - **The address IS the content, read from the owner-only store alone.** No directory between the state home and the
 *   blob may be a link and the file is opened `O_NOFOLLOW`, so nothing outside the store is read; the name and the
 *   re-hash are `./mediaResponse.ts`'s, the byte half every content-addressed picture the console serves meets.
 * - **Pictures and videos only, as bytes** — `./mediaResponse.ts` again, so a hand-step picture read from the
 *   database (`./handShotStore.ts`) is answered under exactly the same rule.
 * - **A document's words, as JSON.** `serveDraftMediaText` (`/api/draft-media/<sha256>/text`; the owner cannot react to a
 *   document whose text they cannot see) answers UTF-8 text or a PDF's extracted text inside a JSON body
 *   the card draws as text nodes, so markdown and HTML reach the owner as their source and never as a page.
 * - **An HTML document, as a sandboxed page, on its own address.** `serveDraftMediaPage`
 *   (`/api/draft-media/<sha256>/page`) answers bytes that ARE an HTML document as one, under the
 *   published-page policy, for the in-app viewer to frame — the one place the store's bytes run as a page, and only
 *   in a sandbox with no reach into the console.
 *
 * Every failure is the same plain 404 naming the hash, because the card branches on nothing but whether it drew.
 */
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { consoleHome, consoleHomeCacheDir, consoleHomePaths } from "./consoleHome";
import type { DraftMediaText } from "./draftMediaText";
import { PAGE_CSP } from "./localPageServe";
import { inlineMediaResponse, isMediaName, mediaMatchesName, mediaNotServed } from "./mediaResponse";

/**
 * The draft-media store under the home this console was started with.
 *
 * @returns the absolute store directory
 */
export function draftMediaStoreDir(): string {
  return consoleHomePaths().draftMedia;
}

/**
 * The store a channel hover window's pictures live in (`src/live/slack/channelMedia.ts`), under the cache directory of
 * the home this console was started with. Same naming, sharding and modes as the draft-media store, so
 * {@link serveDraftMedia} serves it with every check, walking for links from `top` down.
 *
 * @param home the state home; this console's own by default
 * @param cacheRoot the cache root; this process's own by default
 * @returns the absolute store directory and the cache's `homes` directory the link walk stops at, or `undefined` when
 *   the home has no real path
 */
export function slackChannelMediaStoreDir({ home, cacheRoot }: { home?: string; cacheRoot?: string } = {}):
  { storeDir: string; top: string } | undefined {
  const directory = consoleHomeCacheDir({
    ...(home === undefined ? {} : { home }),
    ...(cacheRoot === undefined ? {} : { cacheRoot }),
  });
  if (directory === undefined) {
    return undefined;
  }
  return { storeDir: join(directory, "slack", "channel-media"), top: dirname(directory) };
}

/**
 * Where one blob lives in the store, or `undefined` when the name is not a SHA-256.
 *
 * @param storeDir the draft-media store directory
 * @param sha256 the requested name
 * @returns the blob's path
 */
export function draftMediaPath({ storeDir, sha256 }: { storeDir: string; sha256: string }): string | undefined {
  if (!isMediaName({ sha256 })) {
    return undefined;
  }
  return join(storeDir, sha256.slice(0, 2), sha256);
}

/**
 * Whether any of these entries is a symbolic link. `O_NOFOLLOW` guards only the blob itself, so the directories
 * between the state home and it — `queue`, the store root, the shard — are checked here, the same hops the store
 * refuses to write through (`src/admit/slackDraftMediaStore.ts`, `linkedEntry`). The home itself may be a link.
 *
 * @param entries the directories to check, each of which must exist
 * @returns true when one is a link
 */
async function anyLinked({ entries }: { entries: readonly string[] }): Promise<boolean> {
  for (const entry of entries) {
    if ((await lstat(entry)).isSymbolicLink()) {
      return true;
    }
  }
  return false;
}

/**
 * Every directory strictly below `top` on the way to `dir`, `dir` included — none when `dir` is not under `top`.
 *
 * A store nested deeper than one level under its top (the channel-media store, `<key>/slack/channel-media` under the
 * cache's `homes` directory) has hops the store's own three checks never reach: a linked `slack` would be walked
 * straight through, since `O_NOFOLLOW` guards only the blob.
 *
 * @param top the directory the walk starts below, which may itself be a link
 * @param dir the blob's shard directory
 * @returns the directories to check, nearest the home first
 */
export function directoriesBelow({ top, dir }: { top: string; dir: string }): readonly string[] {
  const hops = relative(top, dir);
  if (hops === "" || hops.startsWith("..") || isAbsolute(hops)) {
    return [];
  }
  const parts = hops.split(sep);
  return parts.map((_, index) => join(top, ...parts.slice(0, index + 1)));
}

/**
 * A plain-text 404 naming which blob is not served.
 *
 * @returns the response
 */
function notServed({ sha256 }: { sha256: string }): Response {
  return mediaNotServed({ sha256, what: "draft attachment" });
}

/**
 * Read one blob off the store and check it is the bytes its name promises: no linked directory on the way, the
 * blob itself opened without following a link, and its SHA-256 recomputed. The send reads the same blob through
 * the same check (`src/admit/slackDraftMediaStore.ts`, `readSlackDraftMedia`), so what this answers is what an
 * approval would upload.
 *
 * @param storeDir the draft-media store directory
 * @param sha256 the requested blob's name
 * @returns the verified bytes, or `undefined` for any failure
 */
async function readVerifiedBlob({
  storeDir,
  sha256,
  top = consoleHome(),
}: {
  storeDir: string;
  sha256: string;
  top?: string;
}): Promise<Uint8Array | undefined> {
  const path = draftMediaPath({ sha256, storeDir });
  if (path === undefined) {
    return undefined;
  }
  let bytes: Uint8Array;
  try {
    const belowHome = directoriesBelow({ dir: dirname(path), top });
    if (await anyLinked({ entries: [dirname(storeDir), storeDir, dirname(path), ...belowHome] })) {
      return undefined;
    }
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      bytes = await handle.readFile();
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
  if (!mediaMatchesName({ bytes, sha256 })) {
    return undefined;
  }
  return bytes;
}

/**
 * Read one blob off the store, check it is the bytes its name promises and a picture or video, and answer it.
 *
 * @param storeDir the draft-media store directory
 * @param sha256 the requested blob's name
 * @param top the directory the link walk starts below, exclusive; the state home when omitted
 * @returns the bytes, or a 404
 */
export async function serveDraftMedia({
  storeDir,
  sha256,
  top,
}: {
  storeDir: string;
  sha256: string;
  top?: string;
}): Promise<Response> {
  const bytes = await readVerifiedBlob({ sha256, storeDir, ...(top === undefined ? {} : { top }) });
  if (bytes === undefined) {
    return notServed({ sha256 });
  }
  return inlineMediaResponse({ bytes, onlyType: undefined, sha256, what: "draft attachment" });
}

/** How an HTML document opens, once a byte-order mark and leading whitespace are gone: a doctype or the root tag. */
const HTML_OPENING = /^(?:<!doctype html[\s>]|<html[\s>])/iu;

/**
 * Whether bytes are an HTML document: UTF-8 text that opens with `<!doctype html` or `<html`. Typed by the bytes,
 * never by the attachment's name, exactly as `./mediaResponse.ts`'s `inlineMediaTypeOf` types a picture.
 *
 * @param bytes the whole blob
 * @returns the document's text, or `undefined` for anything else
 */
export function htmlDocumentOf({ bytes }: { bytes: Uint8Array }): string | undefined {
  const text = utf8TextOf({ bytes });
  if (text === undefined || !HTML_OPENING.test(text.trimStart())) {
    return undefined;
  }
  return text;
}

/**
 * Read one blob off the store, check it is the bytes its name promises and an HTML document, and answer it as a page
 * for the in-app viewer to frame (`/api/draft-media/<sha256>/page`). Any HTML mentioned in a draft or card is cited
 * so it opens in the in-app viewer. It runs under the policy a published local page runs under (`./localPageServe.ts`'s `PAGE_CSP`): a sandbox
 * with no access to the console's own origin and no request out, so the page draws and can do nothing else.
 *
 * @param storeDir the draft-media store directory
 * @param sha256 the requested blob's name
 * @returns the page, or a 404 naming the hash
 */
export async function serveDraftMediaPage({
  storeDir,
  sha256,
}: {
  storeDir: string;
  sha256: string;
}): Promise<Response> {
  const bytes = await readVerifiedBlob({ sha256, storeDir });
  if (bytes === undefined || htmlDocumentOf({ bytes }) === undefined) {
    return notServed({ sha256 });
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": PAGE_CSP,
      "content-type": "text/html; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
    status: 200,
  });
}

/** What a PDF's extractor answered: its text and page counts, or `undefined` when it could not read the document. */
export type PdfTextOf = (args: { bytes: Uint8Array }) => Promise<Extract<DraftMediaText, { kind: "pdf" }> | undefined>;

/** The five bytes every PDF begins with: `%PDF-`. */
const PDF_MAGIC: readonly number[] = [0x25, 0x50, 0x44, 0x46, 0x2d];

/**
 * Bytes as text, when they are text: strict UTF-8 with no NUL. A byte-order mark is dropped, as an editor would.
 *
 * @param bytes the whole blob
 * @returns the text, or `undefined` for bytes that are not UTF-8 text
 */
export function utf8TextOf({ bytes }: { bytes: Uint8Array }): string | undefined {
  if (bytes.includes(0)) {
    return undefined;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * Read one blob off the store, check it is the bytes its name promises, and answer the words in it: a PDF's
 * extracted text, or the bytes themselves when they are UTF-8 text. Typed by the BYTES, never by a name or a query,
 * so the route asks nothing but the hash. Answered as JSON the card draws as text nodes — never as a document the
 * browser would render — with `nosniff` and a sandbox policy besides.
 *
 * @param storeDir the draft-media store directory
 * @param sha256 the requested blob's name
 * @param pdfTextOf how a PDF's text is extracted — the route runs `slopweaver pdf read`, a test passes a fake
 * @returns the text as JSON, or a 404 naming the hash
 */
export async function serveDraftMediaText({
  storeDir,
  sha256,
  pdfTextOf,
}: {
  storeDir: string;
  sha256: string;
  pdfTextOf: PdfTextOf;
}): Promise<Response> {
  const bytes = await readVerifiedBlob({ sha256, storeDir });
  if (bytes === undefined) {
    return notServed({ sha256 });
  }
  let answer: DraftMediaText | undefined;
  if (PDF_MAGIC.every((byte, index) => bytes[index] === byte)) {
    answer = await pdfTextOf({ bytes });
  } else {
    const text = utf8TextOf({ bytes });
    if (text !== undefined) {
      answer = { kind: "text", text };
    }
  }
  if (answer === undefined) {
    return notServed({ sha256 });
  }
  return new Response(JSON.stringify(answer), {
    headers: {
      "cache-control": "no-store",
      "content-security-policy": "sandbox; default-src 'none'",
      "content-type": "application/json; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
    status: 200,
  });
}
