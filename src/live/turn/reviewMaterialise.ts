/**
 * Working copies of a review's stored rows, written into the ask's drop (`./turnDrop.ts`) for the one reader that
 * still takes a PATH: `turn answer --verdict <path>`, and the worker told which reviewed answer a clean verdict cleared.
 *
 * The verdict a reviewer writes into the drop is ingested into the store and the drop file removed
 * (`./reviewStore.ts`'s `ingestWaitingVerdict`), so the path the reviewer was told no longer holds it. These copies
 * are what a later command is pointed at instead: rebuilt from the row on every read, never ingested back (their
 * names are not `verdict.json`), and never the authority — the row is.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskIdentity } from "../ask/identity.js";
import { CURRENT_VERDICT_FILE } from "./checkpoint.js";
import { reviewedAnswerFileName, type ReviewStores } from "./reviewStore.js";
import { materialiseInDrop } from "./turnDrop.js";
import type { TurnRecordError } from "./turnRecordErrors.js";
import { askKeyOf } from "./turnRecordStore.js";

/** The basename the current verdict's working copy is written under. */
export const CURRENT_VERDICT_COPY_FILE = "verdict-current.json";

/**
 * Write the ask's current stored verdict into its drop as a file a later command can open.
 *
 * @param home the state home
 * @param turnRecords the review port
 * @returns the copy's path, `undefined` when no verdict is stored, or the refusal
 */
export async function materialiseCurrentVerdict({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: ReviewStores;
}): Promise<Result<string | undefined, TurnRecordError>> {
  const stored = await turnRecords.reviews.readVerdict({
    askKey: askKeyOf({ identity: askIdentity }),
    fileName: CURRENT_VERDICT_FILE,
    home,
  });
  if (stored.isErr()) {
    return err(stored.error);
  }
  if (stored.value === undefined) {
    return ok(undefined);
  }
  return materialiseInDrop({
    home,
    identity: askIdentity,
    name: CURRENT_VERDICT_COPY_FILE,
    text: stored.value.document,
  });
}

/**
 * Write one reviewed-answer snapshot into the ask's drop, under the name it is stored by.
 *
 * @param digest the digest the snapshot is stored under
 * @param home the state home
 * @param turnRecords the review port
 * @returns the copy's path, `undefined` when no such snapshot is stored, or the refusal
 */
export async function materialiseReviewedAnswer({
  askIdentity,
  digest,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  digest: string;
  home: string;
  turnRecords: ReviewStores;
}): Promise<Result<string | undefined, TurnRecordError>> {
  const name = reviewedAnswerFileName({ digest });
  const stored = await turnRecords.reviews.readReviewedAnswer({
    askKey: askKeyOf({ identity: askIdentity }),
    fileName: name,
    home,
  });
  if (stored.isErr()) {
    return err(stored.error);
  }
  if (stored.value === undefined) {
    return ok(undefined);
  }
  return materialiseInDrop({
    home,
    identity: askIdentity,
    name,
    text: `${JSON.stringify(stored.value, null, 2)}\n`,
  });
}
