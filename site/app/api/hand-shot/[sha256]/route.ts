/**
 * One hand step's picture, for its queue card to draw with the red boxes over it: `/api/hand-shot/<sha256>` answers
 * the `hand_step_shot` row `hand post --shot` recorded with the posting that names it. Every check — the name is a
 * SHA-256, the recorded length is the length read, the bytes re-hashed, a PNG read off the bytes — is
 * `../../../../lib/handShotStore.ts`'s: a picture not held, or held wrong, is a plain 404, and a store outage a 503.
 */
import { serveHandShot, storeHandShotRow } from "../../../../lib/handShotStore";

/** Never prerendered: it reads the store every time. */
export const dynamic = "force-dynamic";

/**
 * Serve one recorded step picture.
 *
 * @param _request unused: the hash is the whole question
 * @param context the dynamic segment: the picture's SHA-256
 * @returns the picture, a 404 naming the hash, or a 503 when the store could not answer
 */
export async function GET(_request: Request, context: { params: Promise<{ sha256: string }> }): Promise<Response> {
  const { sha256 } = await context.params;
  return serveHandShot({ readRow: storeHandShotRow, sha256 });
}
