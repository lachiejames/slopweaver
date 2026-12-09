/**
 * NO SECOND REVIEWER ROUND AFTER A CLEAN ONE — `turn review` refuses to boot a reviewer onto an answer whose
 * previous round already came back `clean`, and prints the code diff of the two answer files instead.
 *
 * ## The measured cost
 *
 * Ask `C0SYN000005-1789443736.519609`: round 1 came back `clean` carrying two LOW-impact nits, the
 * worker edited the answer, the edit voided the verdict (it binds the answer's digest), and round 2 booted
 * to return `clean` again — 5.7 to 23.2 minutes a round, median 12, over a day's public turns.
 * Reproduce: `psql "$SLOPWEAVER_STORE_URL" -Atc "select document->>'text' from keyed_register where register =
 * 'slack-review-verdicts' and key like 'C0SYN000005-1789443736.519609/verdict%'"` and read each verdict's
 * `outcome` and the `impact` of every claim whose `support` is not `supported`. `skills/loop-bot/reference/posting.md` already said a clean verdict means POST and the
 * low-impact residue is advisory; nothing enforced it, and this is the enforcement.
 *
 * ## Why it refuses rather than carrying the verdict across
 *
 * The alternative reading of "settle it by a code diff" is to rebind the clean verdict onto the edited bytes.
 * That writes a reviewer's approval onto an answer no reviewer read — a two-word edit can turn 7 into 30 — which
 * is the laundering `live/turn/answerChange.ts`'s header forbids. So the diff is printed as EVIDENCE for the
 * worker: every path it moved since the clean round, computed from the two files, beside the reviewed file and
 * the verdict that already clears it. Posting that file costs nothing; the round it replaces cost twelve minutes.
 *
 * The hatch exists for posting.md's own exception: a low-impact claim that is materially WRONG is not polish,
 * and fixing it is worth the round.
 */
import { hatchFor } from "../../../hatch/lookup.js";
import { hatchRefusalLines } from "../../../hatch/render.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import { answerChangeLines } from "../../../live/turn/answerChange.js";
import { materialiseCurrentVerdict, materialiseReviewedAnswer } from "../../../live/turn/reviewMaterialise.js";
import type { CarriedForward } from "../../../live/turn/reviewRounds.js";
import { previousAnswerChanges, type ReviewStores } from "../../../live/turn/reviewStore.js";

/**
 * The refusal lines when the outgoing round was `clean`, or nothing when a further round is warranted.
 *
 * @param answer the answer the caller wants reviewed again
 * @param askIdentity the ask being reviewed
 * @param env the environment the hatch is read from
 * @param home the resolved state home
 * @param inherited what the outgoing round left — its outcome and the digest its verdict bound
 * @param turnRecords the review port the clean verdict and the answer it cleared are read through, each written
 *   into the ask's drop as a file the worker's `turn answer` line can name
 * @returns the lines to print and refuse on — empty when the round may open
 */
export async function reviewAfterCleanRefusal({
  answer,
  askIdentity,
  env,
  home,
  inherited,
  turnRecords,
}: {
  answer: unknown;
  askIdentity: AskIdentity;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  inherited: Pick<CarriedForward, "previousOutcome" | "round" | "settledDigest">;
  turnRecords: ReviewStores;
}): Promise<readonly string[]> {
  if (inherited.previousOutcome !== "clean" || inherited.settledDigest === undefined) {
    return [];
  }
  // The LITERAL variable, because `src/devLint/escapeHatch.ts` checks a row's `reader` names it in this file.
  if (env["SLOPWEAVER_ALLOW_REVIEW_AFTER_CLEAN"] === "1") {
    return [];
  }
  const digest = inherited.settledDigest;
  const reviewed = await materialiseReviewedAnswer({ askIdentity, digest, home, turnRecords });
  if (reviewed.isErr()) {
    return [reviewed.error.message];
  }
  const verdict = await materialiseCurrentVerdict({ askIdentity, home, turnRecords });
  if (verdict.isErr()) {
    return [verdict.error.message];
  }
  const changes = await previousAnswerChanges({ answer, askIdentity, home, inherited, turnRecords });
  return [
    `round ${String(inherited.round - 1)} of review for this ask came back CLEAN, bound to ${digest}.`,
    "Its low-impact residue is advisory (skills/loop-bot/reference/posting.md), and editing the answer voided it.",
    ...answerChangeLines({ changes }).filter((line) => line.length > 0),
    `Post the answer that verdict cleared — ${String(reviewed.value)} — on your usual turn answer line with --verdict ${String(verdict.value)}`,
    ...hatchRefusalLines({
      detail: `round ${String(inherited.round - 1)} was clean`,
      hatch: hatchFor({ id: "review-after-clean" }),
    }),
  ];
}
