/**
 * What already stands before `slopweaver github pr review-prepare` writes a packet: the comments on the pull request,
 * whether the fleet's own walkthrough round stands there, and a review this exact manifest already has. Read by
 * `./prDescriptionReviewPrepareRun.ts`, which builds no packet when either refusal here fires.
 */
import { ok, type Result } from "#lib/result.js";

import {
  type DescriptionReviewError,
  DescriptionReviewErrors,
} from "../../../outbound/github/descriptionReviewErrors.js";
import { readPrepareEvidence } from "../../../outbound/github/descriptionReviewEvidence.js";
import type { DescriptionManifestReading } from "../../../outbound/github/descriptionReviewGate.js";
import { readReceipt } from "../../../outbound/github/descriptionReviewStore.js";
import type {
  DescriptionReviewComment,
  ExistingPullRequestComment,
} from "../../../outbound/github/descriptionReviewTypes.js";
import {
  reviewPrepareSelfReviewError,
  type WalkthroughStanding,
} from "../../../outbound/github/descriptionReviewWalkthrough.js";
import type { GithubPrReviewPrepareArgs } from "./prDescriptionReviewCore.js";
import type { GithubPrDescriptionReviewDeps } from "./prDescriptionReviewRun.js";

/**
 * The comments already on the pull request: none for one not yet opened, else read whole from GitHub with the
 * threads this write resolves marked superseded. Beside them, what the self-review record says about a walkthrough
 * round already standing there, which the walkthrough decision reads.
 *
 * @param comments the inline comments the write posts; non-empty means a self-review round
 * @returns the comments and the round's standing, or why they could not be read
 */
export async function priorPullRequestState({
  args,
  comments,
  deps,
  home,
}: {
  args: GithubPrReviewPrepareArgs;
  comments: readonly DescriptionReviewComment[];
  deps: GithubPrDescriptionReviewDeps;
  home: string;
}): Promise<
  Result<
    { readonly comments: readonly ExistingPullRequestComment[]; readonly standing: WalkthroughStanding },
    DescriptionReviewError
  >
> {
  if (args.pullRequest.kind === "new") {
    return ok({ comments: [], standing: { kind: "new" } });
  }
  const [owner, repo] = args.repository.split("/");
  return readPrepareEvidence({
    home,
    number: args.pullRequest.number,
    outgoingComments: comments,
    owner: owner!,
    readComments: deps.readComments,
    repo: repo!,
  });
}

/**
 * Why no packet may be written over this manifest, else nothing. The walkthrough is decided first, before the receipt
 * read and before anything is written, so a review never runs on a packet it would only refuse for the walkthrough it
 * lacks; then a manifest that already has its review is refused.
 *
 * @param comments the inline comments the write posts
 * @param standing what the self-review record says about a round already on the pull request
 * @param manifestSha256 the digest of the evidence-bound manifest the packet would bind, so a packet whose cited
 *   evidence changed is a new packet rather than one already reviewed
 * @returns `SELF_REVIEW_REQUIRED`, `ALREADY_REVIEWED` or a receipt-read failure, or undefined when a packet may be built
 */
export function refusalBeforePacket({
  comments,
  home,
  manifestSha256,
  reading,
  standing,
}: {
  comments: readonly DescriptionReviewComment[];
  home: string;
  manifestSha256: string;
  reading: DescriptionManifestReading;
  standing: WalkthroughStanding;
}): DescriptionReviewError | undefined {
  const walkthrough = reviewPrepareSelfReviewError({ comments, entries: reading.change.entries, standing });
  if (walkthrough !== undefined) {
    return walkthrough;
  }
  const existing = readReceipt({ home, manifestSha256 });
  if (existing.isErr()) {
    return existing.error;
  }
  if (existing.value === undefined) {
    return undefined;
  }
  const { receiptId, verdict } = existing.value;
  return DescriptionReviewErrors.alreadyReviewed({ manifestSha256, receiptId, verdict });
}
