/**
 * One hand step's picture, read from the store for its Queue card: the `hand_step_shot` row `hand post --shot`
 * recorded in the same transaction as the posting that names it (`src/hand/registerStore.ts`).
 *
 * Every check before a byte is sent is `./mediaResponse.ts`'s — the name is a SHA-256, the bytes hash to it — plus
 * this table's own: the row's recorded length is the length read, and the bytes are a PNG, the one type a step's
 * picture is. A picture the store does not hold, or holds wrong, is a plain 404; a store that cannot be reached or
 * selected is a 503 saying so, never "no picture". The card branches only on whether it drew, so both leave it
 * undrawn, but a reader of the response can tell an outage from an absence.
 *
 * The store is selected exactly as the Queue's listener selects it (`./storeQueuePostgres.ts`'s
 * `selectConsoleStoreUrl`), so the console never reads a store off this machine, and the connection string is never
 * logged or answered.
 */
import postgres from "postgres";

import { inlineMediaResponse, isMediaName, mediaMatchesName, mediaNotServed } from "./mediaResponse";
import { selectConsoleStoreUrl } from "./storeQueuePostgres";

/** What the 404 calls the blob it did not serve. */
const WHAT = "hand-step picture";

/** How long the driver may take to connect before the read counts as failed, in seconds. */
const CONNECT_TIMEOUT_S = 5;

/** How long an end waits for the read before destroying the connection, in seconds. */
const END_TIMEOUT_S = 5;

/** One `hand_step_shot` row's bytes and the length the store recorded beside them. */
export interface HandShotRow {
  readonly body: Uint8Array;
  readonly byteLength: number;
}

/** Read one row by digest: the row, `undefined` when none is held, or a throw when the store cannot answer. */
export type ReadHandShotRow = (request: { readonly sha256: string }) => Promise<HandShotRow | undefined>;

/**
 * The response for one requested picture, given the row the store answered. Pure.
 *
 * @param sha256 the requested name
 * @param row what the store held under it, `undefined` when nothing
 * @returns the PNG, or the plain 404 naming the hash
 */
export function handShotResponse({ sha256, row }: { sha256: string; row: HandShotRow | undefined }): Response {
  if (row === undefined || row.byteLength !== row.body.length || !mediaMatchesName({ bytes: row.body, sha256 })) {
    return mediaNotServed({ sha256, what: WHAT });
  }
  return inlineMediaResponse({ bytes: row.body, onlyType: "image/png", sha256, what: WHAT });
}

/**
 * Serve one step picture through whichever row reader it is handed — the route's is {@link storeHandShotRow}, a
 * test's a plain function.
 *
 * @param sha256 the requested name
 * @param readRow the store lookup, which may throw for an outage
 * @returns the PNG, the plain 404 naming the hash for a picture not held, or a 503 when the store could not answer
 */
export async function serveHandShot({
  sha256,
  readRow,
}: {
  sha256: string;
  readRow: ReadHandShotRow;
}): Promise<Response> {
  // A name that is not a digest never reaches the store at all.
  if (!isMediaName({ sha256 })) {
    return mediaNotServed({ sha256, what: WHAT });
  }
  let row: HandShotRow | undefined;
  try {
    row = await readRow({ sha256 });
  } catch {
    return storeUnavailable({ sha256 });
  }
  return handShotResponse({ row, sha256 });
}

/**
 * The response when the store could not answer: a 503 that names the hash and says the store, not the picture, is
 * what is missing. The cause is never answered, so no connection string can leak.
 *
 * @param sha256 the requested name
 * @returns the plain-text 503
 */
function storeUnavailable({ sha256 }: { sha256: string }): Response {
  return new Response(`the store could not be read for ${WHAT} ${sha256}`, {
    headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
    status: 503,
  });
}

/**
 * One row read off a store at a connection string, over a connection this function opens and always ends.
 *
 * @param url the store's connection string
 * @param sha256 the requested name
 * @returns the row, or `undefined` when none is held; throws when the store cannot answer
 */
export async function handShotRowAt({
  url,
  sha256,
}: {
  url: string;
  sha256: string;
}): Promise<HandShotRow | undefined> {
  const sql = postgres(url, { connect_timeout: CONNECT_TIMEOUT_S, max: 1, onnotice: () => undefined });
  try {
    const rows = await sql<{ body: Uint8Array; byte_length: number }[]>`select body, byte_length
      from public.hand_step_shot where sha256 = ${sha256}`;
    const row = rows.at(0);
    if (row === undefined) {
      return undefined;
    }
    return { body: row.body, byteLength: row.byte_length };
  } finally {
    await sql.end({ timeout: END_TIMEOUT_S }).catch(() => undefined);
  }
}

/**
 * The route's row reader: this console's selected store, or a throw when none can be selected — which
 * {@link serveHandShot} answers as its 503.
 *
 * @param sha256 the requested name
 * @returns the row, or `undefined` when none is held
 */
export async function storeHandShotRow({ sha256 }: { sha256: string }): Promise<HandShotRow | undefined> {
  const url = selectConsoleStoreUrl({ home: undefined });
  if (url.isErr()) {
    throw new Error(url.error.message);
  }
  return handShotRowAt({ sha256, url: url.value });
}
