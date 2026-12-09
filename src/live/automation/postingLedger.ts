/**
 * Where each firing that posted put its message — recorded by the executor when the post is confirmed, read by
 * the Automations page. The record lives in the store's `recipe-postings` register (`./postingPort.ts`), one row per
 * firing keyed by its `slotAttemptKey`.
 *
 * ## Why a record and not a recomputation
 *
 * A scheduled post's door reservation is keyed by a digest of the actor, the channel and the slot's delivery key
 * (`../../outbound/slack/fingerprint.ts#duplicateKey`), so a reader COULD re-derive it. It would be wrong exactly
 * when it matters: the channel comes from the row's `params`, its `channelApprovals` and the profile's
 * `promptChannel`, every one of which can change after the firing, and the re-derived key then names a reservation
 * that does not exist. The reservation also carries no workspace, so it could never yield a link. So the executor,
 * which holds the admitted channel and the confirmed `ts` in hand, writes them down once, keyed by the firing.
 *
 * A firing from before this record existed has none, and the page says so rather than guessing.
 */

import { isRecord } from "../../lib/parsers.js";
import type { Result } from "../../lib/result.js";
import type { RecipeError } from "./errors.js";
import type { FiringPostingPort } from "./postingPort.js";

/** One firing's confirmed post. */
export interface FiringPosting {
  readonly recipeId: string;
  readonly slotIso: string;
  /** The conversation the post was admitted to. */
  readonly channel: string;
  /** The posted message's own ts, which is the thread any answer to it lands in. */
  readonly ts: string;
  readonly postedAtIso: string;
}

/**
 * Decode a stored posting, or `undefined` when the value is not one.
 *
 * @param value the stored document
 * @returns the posting
 */
export function postingOf({ value }: { value: unknown }): FiringPosting | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { recipeId, slotIso, channel, ts, postedAtIso } = value;
  if (
    typeof recipeId !== "string" ||
    typeof slotIso !== "string" ||
    typeof channel !== "string" ||
    typeof ts !== "string" ||
    typeof postedAtIso !== "string"
  ) {
    return undefined;
  }
  return { channel, postedAtIso, recipeId, slotIso, ts };
}

/**
 * Record one firing's confirmed post. A second write for the same firing replaces the first, which is right: the
 * door refuses a second delivery of one firing, so a second confirmed ts is the same message read back. The replace
 * is one compare-and-set on the row it read, never retried.
 *
 * @param postings the posting register's port
 * @param home the state home
 * @param posting what was posted, where and when
 * @returns nothing on success, or why the record could not be written
 */
export async function recordFiringPosting({
  postings,
  home,
  posting,
}: {
  postings: FiringPostingPort;
  home: string;
  posting: FiringPosting;
}): Promise<Result<void, RecipeError>> {
  return postings.record({ home, posting });
}

/**
 * Read one firing's posting record: the posting, `undefined` when that firing recorded none, or why the row there
 * would not read. Reads only the one row the firing names, never the register.
 *
 * @param postings the posting register's port
 * @param home the state home
 * @param recipeId the row
 * @param slotIso the firing
 * @returns the posting, none, or the reason
 */
export async function readFiringPosting({
  postings,
  home,
  recipeId,
  slotIso,
}: {
  postings: FiringPostingPort;
  home: string;
  recipeId: string;
  slotIso: string;
}): Promise<Result<FiringPosting | undefined, RecipeError>> {
  return postings.read({ home, recipeId, slotIso });
}
