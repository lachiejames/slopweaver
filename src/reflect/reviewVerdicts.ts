/**
 * Every ask's stored review verdicts, read from the store for `reflect brief`'s review collector
 * (`./collectReview.ts`): the `slack-review-verdicts` rows grouped by ask, each joined to its standing record's
 * `spawnedAt` — the join the collector used to make by hand over `live/slack/reviews/<ask>/`.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { ReviewPort } from "../live/turn/reviewPort.js";
import type { TurnRecordError } from "../live/turn/turnRecordErrors.js";
import type { AskReviewVerdicts } from "./collectReview.js";

/**
 * The ask a stored key names, as the identity the review port keys by. A Slack channel id and a message `ts` carry no
 * `-`, so the key splits at its first one. The port keys by channel and message alone, so the thread is the message's
 * own `ts` here and is never read.
 *
 * @param ask the stored key, `<channel>-<messageTs>`
 * @returns the identity
 */
function identityOfKey({ ask }: { ask: string }): { channel: string; messageTs: string; threadTs: string } {
  const dash = ask.indexOf("-");
  const messageTs = ask.slice(dash + 1);
  return { channel: ask.slice(0, dash), messageTs, threadTs: messageTs };
}

/**
 * Read every ask's verdicts, each with its standing round's spawn instant. A record that will not decode dates its
 * current verdict as nothing (`""`), exactly as an unreadable `record.json` did; a store outage refuses.
 *
 * @param home the state home
 * @param reviews the review port
 * @returns one entry per ask that stored a verdict, or the outage
 */
export async function readReviewVerdictsForReflect({
  home,
  reviews,
}: {
  home: string;
  reviews: ReviewPort;
}): Promise<Result<readonly AskReviewVerdicts[], TurnRecordError>> {
  const stored = await reviews.verdicts({ askKey: undefined, home });
  if (stored.isErr()) {
    return err(stored.error);
  }
  const byAsk = new Map<string, { fileName: string; text: string }[]>();
  for (const file of stored.value) {
    const files = byAsk.get(file.askKey);
    const entry = { fileName: file.fileName, text: file.document };
    if (files === undefined) {
      byAsk.set(file.askKey, [entry]);
    } else {
      files.push(entry);
    }
  }
  const asks: AskReviewVerdicts[] = [];
  for (const [ask, verdicts] of byAsk) {
    const record = await reviews.readRecord({ home, identity: identityOfKey({ ask }) });
    if (record.isErr() && record.error.code !== "TURN_RECORD_INVALID") {
      return err(record.error);
    }
    const spawnedAt = record.isOk() && record.value !== undefined ? record.value.document.spawnedAt : "";
    asks.push({ ask, spawnedAt, verdicts });
  }
  return ok(asks);
}
