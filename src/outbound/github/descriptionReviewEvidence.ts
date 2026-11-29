/**
 * The comments already on an open pull request as a description review judges them: read whole from GitHub, with
 * every thread the write itself resolves marked superseded.
 *
 * `github pr review-prepare` builds the packet from this and the write verbs' last check
 * (`../../cli/commands/github/descriptionReviewCheck.ts`) re-reads it, so both see the same marks from the same
 * sources. A write that posts inline comments is a self-review round, and a round resolves the previous round its
 * ledger owns in the same mutation (`../../cli/commands/github/selfReviewRun.ts`), so those threads are read from the
 * same ledger, through the same {@link ownedThreadIds}, bound to the pull request's node id the read returned. A write
 * posting no comments resolves nothing, so its ledger read marks nothing: it only says whether the fleet's own round
 * already stands, which the prepare's walkthrough decision asks (`./descriptionReviewWalkthrough.ts`). A round whose
 * send would refuse on a held reservation resolves nothing either, so that write is refused here rather than reviewed
 * as if it would.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { DescriptionReviewCommentsReader } from "./descriptionReviewComments.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import { markSupersededReviewComments } from "./descriptionReviewHistory.js";
import type { DescriptionReviewComment, ExistingPullRequestComment } from "./descriptionReviewTypes.js";
import type { WalkthroughStanding } from "./descriptionReviewWalkthrough.js";
import {
  readSelfReviewReservation,
  readSelfReviewRound,
  selfReviewLockHeld,
  selfReviewLocus,
} from "./selfReviewLedger.js";
import { ownedThreadIds } from "./selfReviewRound.js";

/**
 * Read an open pull request's comments and mark the threads this write resolves.
 *
 * @param request which pull request to read, the inline comments the write posts, and the comment reader
 * @returns the comments, superseded marks applied, or why they or the round's ledger could not be read
 */
export async function readDescriptionReviewEvidence(
  request: DescriptionReviewEvidenceRequest,
): Promise<Result<readonly ExistingPullRequestComment[], DescriptionReviewError>> {
  return (await readPrepareEvidence(request)).map(({ comments }) => comments);
}

/** Which open pull request's comments to read, and the comments the write posts beside them. */
interface DescriptionReviewEvidenceRequest {
  readonly home: string;
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
  /** The inline comments the write posts; non-empty means a self-review round. */
  readonly outgoingComments: readonly DescriptionReviewComment[];
  /** Reads the pull request's comments; a test passes a plain function. */
  readonly readComments: DescriptionReviewCommentsReader;
}

/**
 * Read an open pull request's comments as {@link readDescriptionReviewEvidence} does, and say whether the fleet's
 * own walkthrough round already stands on it, which `github pr review-prepare` asks before building a packet that
 * posts no round (`./descriptionReviewWalkthrough.ts`). A record that cannot be trusted is `unreadable` when the
 * write posts no round, so the walkthrough decision refuses on it, and the same refusal as ever when it posts one.
 *
 * @param outgoingComments the inline comments the write posts; non-empty means a self-review round
 * @param readComments reads the pull request's comments; a test passes a plain function
 * @returns the comments, superseded marks applied, and the round's standing, or why they could not be read
 */
export async function readPrepareEvidence({
  home,
  owner,
  repo,
  number,
  outgoingComments,
  readComments,
}: DescriptionReviewEvidenceRequest): Promise<
  Result<
    { readonly comments: readonly ExistingPullRequestComment[]; readonly standing: WalkthroughStanding },
    DescriptionReviewError
  >
> {
  const reading = await readComments({ home, number, owner, repo });
  if (reading.isErr()) {
    return err(reading.error);
  }
  const locus = selfReviewLocus({ number, owner, repo });
  const round = readSelfReviewRound({ home, locus, pullRequestId: reading.value.pullRequestId });
  if (outgoingComments.length === 0) {
    const { comments } = reading.value;
    if (round.isErr()) {
      return ok({ comments, standing: { detail: round.error.join("; "), kind: "unreadable" } });
    }
    return ok({
      comments,
      standing: { existing: comments, kind: "open", ownedThreadIds: ownedThreadIds({ read: round.value }) },
    });
  }
  if (round.isErr()) {
    // An untrusted ledger names no thread this write would resolve, and the round's own send refuses on it too.
    return err(DescriptionReviewErrors.commentsReadFailed({ detail: round.error.join("; ") }));
  }
  // A held reservation or lock makes the round's own send refuse before it resolves anything
  // (`preDoorPreviousRound`, `../../cli/commands/github/selfReviewRun.ts`), so marking that round superseded would
  // hide a thread that stays live after the description goes out. The same two reads, the same refusal.
  const held = readSelfReviewReservation({ home, locus });
  if (held.isErr()) {
    return err(DescriptionReviewErrors.commentsReadFailed({ detail: held.error.join("; ") }));
  }
  if (held.value !== null) {
    return err(DescriptionReviewErrors.selfReviewReserved({ heldHeadSha: held.value.headSha, number, owner, repo }));
  }
  if (selfReviewLockHeld({ home, locus })) {
    return err(DescriptionReviewErrors.selfReviewReserved({ heldHeadSha: null, number, owner, repo }));
  }
  const superseded = ownedThreadIds({ read: round.value });
  return ok({
    comments: markSupersededReviewComments({ comments: reading.value.comments, supersededThreadIds: superseded }),
    standing: { existing: reading.value.comments, kind: "open", ownedThreadIds: superseded },
  });
}
