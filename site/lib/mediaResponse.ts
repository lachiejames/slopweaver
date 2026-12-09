/**
 * The byte half of serving a content-addressed picture to a Queue card: whether bytes are what their name promises
 * and a picture a browser draws inline, and the response either way. Pure over bytes already in hand, so the draft
 * media's filesystem reader (`./draftMediaServe.ts`) and the hand-step pictures' store reader (`./handShotStore.ts`)
 * meet exactly the same checks.
 *
 * - **The address IS the content.** Only exactly 64 lowercase hex characters is a name, and the bytes are hashed again
 *   and must match it before one byte is sent, so bytes swapped or corrupted under a name are refused rather than
 *   shown as the ones the owner approves.
 * - **Pictures and videos only, as bytes.** The type is read off the bytes — never a filename or a query — and only
 *   a PNG, JPEG, GIF, WebP, BMP or MP4/QuickTime container is answered, with `nosniff` and a sandbox policy, so
 *   nothing a store holds can be served as a document the browser would run.
 *
 * Every failure is the same plain 404 naming the hash, because the card branches on nothing but whether it drew.
 */
import { createHash } from "node:crypto";

/** A content-addressed blob's name: its lowercase-hex SHA-256. */
const SHA256 = /^[0-9a-f]{64}$/u;

/**
 * Whether a requested name is a blob's name at all — 64 lowercase hex characters — so no request can spell a path.
 *
 * @param sha256 the requested name
 * @returns true for a well-formed name
 */
export function isMediaName({ sha256 }: { sha256: string }): boolean {
  return SHA256.test(sha256);
}

/**
 * Whether bytes hash to exactly the name they were asked for by.
 *
 * @param sha256 the requested name
 * @param bytes the bytes found under it
 * @returns true when they are the bytes the name promises
 */
export function mediaMatchesName({ sha256, bytes }: { sha256: string; bytes: Uint8Array }): boolean {
  return isMediaName({ sha256 }) && createHash("sha256").update(bytes).digest("hex") === sha256;
}

/** Leading bytes → the picture type they open, matched at offset 0. */
const SIGNATURES: readonly { readonly type: string; readonly magic: readonly number[] }[] = [
  { magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], type: "image/png" },
  { magic: [0xff, 0xd8, 0xff], type: "image/jpeg" },
  { magic: [0x47, 0x49, 0x46, 0x38], type: "image/gif" },
  { magic: [0x42, 0x4d], type: "image/bmp" },
];

/**
 * The picture or video type bytes open with, or `undefined` for anything else — a document, a TIFF, an unknown.
 *
 * @param bytes the whole blob
 * @returns the content type to serve it as
 */
export function inlineMediaTypeOf({ bytes }: { bytes: Uint8Array }): string | undefined {
  const opens = SIGNATURES.find(({ magic }) => magic.every((byte, index) => bytes[index] === byte));
  if (opens !== undefined) {
    return opens.type;
  }
  if (fourCc({ at: 0, bytes }) === "RIFF" && fourCc({ at: 8, bytes }) === "WEBP") {
    return "image/webp";
  }
  if (fourCc({ at: 4, bytes }) === "ftyp") {
    return fourCc({ at: 8, bytes }) === "qt  " ? "video/quicktime" : "video/mp4";
  }
  return undefined;
}

/** The four bytes at `at`, as characters — a RIFF or ISO-BMFF box field. */
function fourCc({ bytes, at }: { bytes: Uint8Array; at: number }): string {
  return String.fromCodePoint(...bytes.subarray(at, at + 4));
}

/**
 * A plain-text 404 naming which blob is not served.
 *
 * @param what what the blob is, as the line names it — `draft attachment`, `hand-step picture`
 * @param sha256 the requested name
 * @returns the response
 */
export function mediaNotServed({ what, sha256 }: { what: string; sha256: string }): Response {
  return new Response(`no ${what} ${sha256}`, {
    headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
    status: 404,
  });
}

/**
 * Answer bytes already checked against their name as the picture or video they open as, or the 404 when they are
 * neither — or not the one type a caller admits.
 *
 * @param what what the blob is, for the 404's line
 * @param sha256 the requested name
 * @param bytes the verified bytes
 * @param onlyType the one content type this route serves, `undefined` for every inline type
 * @returns the bytes, or a 404 naming the hash
 */
export function inlineMediaResponse({
  what,
  sha256,
  bytes,
  onlyType,
}: {
  what: string;
  sha256: string;
  bytes: Uint8Array;
  onlyType: string | undefined;
}): Response {
  const type = inlineMediaTypeOf({ bytes });
  if (type === undefined || (onlyType !== undefined && type !== onlyType)) {
    return mediaNotServed({ sha256, what });
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      // Content-addressed: these bytes can never change under this name.
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "sandbox; default-src 'none'",
      "content-type": type,
      "x-content-type-options": "nosniff",
    },
    status: 200,
  });
}
