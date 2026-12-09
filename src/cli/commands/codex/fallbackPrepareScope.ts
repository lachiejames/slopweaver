/**
 * The diff a `codex review-fallback prepare` reviews, and the tree it was cut from — split out of
 * `./fallbackReviewRun.ts`, which writes the request this scope is bound into.
 */
import { refusalMessage } from "../../../codex/diff.js";
import { captureReviewDiffWithProvenance, type ReviewDiff } from "../../../codex/gitDiff.js";
import type { CodexPassTree } from "../../../codex/types.js";
import { logger } from "../../../lib/logger.js";
import { EXIT_ERROR, EXIT_USAGE } from "../../exitCodes.js";

/** What a prepare reviews: the captured diff and the one tree it was cut from. */
export interface FallbackScope {
  readonly diff: ReviewDiff;
  readonly tree: CodexPassTree;
}

/**
 * Capture the review diff with the tree BRACKETED around the read, not taken after it.
 *
 * The tree used to be captured once the diff was already in hand, which reads the checkout as it stands a few git
 * invocations later — the same subject error `reviewPassProvenance` (`../../../codex/passProvenance.ts`) exists for,
 * on the arm that stands in for a review when Codex is capped. A receipt binds to the tree its diff was CUT FROM or
 * to nothing. Prints the refusal before returning an exit code.
 *
 * @param base the ref the diff is cut against
 * @param maxDiffBytes the largest diff a review accepts
 * @param repo the checkout the diff is read from
 * @returns the scope, or the exit code to stop on
 */
export function captureFallbackScope({
  base,
  maxDiffBytes,
  repo,
}: {
  base: string;
  maxDiffBytes: number;
  repo: string;
}): FallbackScope | number {
  const captured = captureReviewDiffWithProvenance({ base, cwd: repo, maxBytes: maxDiffBytes });
  if (captured.isErr()) {
    logger.error({
      msg: `codex review-fallback prepare: could not capture the review diff: ${captured.error.message}`,
    });
    return EXIT_ERROR;
  }
  if (captured.value.capture.isErr()) {
    logger.error({ msg: refusalMessage({ refusal: captured.value.capture.error }) });
    return EXIT_USAGE;
  }
  const tree = captured.value.tree;
  if (tree === undefined) {
    logger.error({
      msg:
        "codex review-fallback prepare: the checkout moved while the diff was being read, so no single tree " +
        "describes it and nothing could bind a receipt to one — re-run on a settled tree",
    });
    return EXIT_ERROR;
  }
  return { diff: captured.value.capture.value, tree };
}
