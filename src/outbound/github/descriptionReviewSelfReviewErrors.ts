/**
 * The description-review domain's three self-review failures: a round already reserved, a write owing a walkthrough
 * it does not post, and a walkthrough breaking a packing rule. Members of `DescriptionReviewError` and built through `DescriptionReviewErrors`
 * (`./descriptionReviewErrors.ts`), which spreads these builders in; kept beside it because both read the self-review
 * ledger's terms rather than the packet's.
 */
import { selfReviewLocus } from "./selfReviewLedger.js";

/**
 * A self-review round is already reserved for the pull request, so this write's own round would refuse before it
 * resolves anything, and the previous round cannot be read as superseded. A reservation never expires.
 */
export interface DescriptionReviewSelfReviewReservedError {
  readonly code: "SELF_REVIEW_RESERVED";
  readonly message: string;
  /** The self-review ledger's locus for the pull request, `owner/repo#number`. */
  readonly locus: string;
}

/**
 * A prepare whose write posts no inline walkthrough over a change set touching a file that is not documentation, on
 * a pull request with no round of the fleet's own standing: the review would refuse it, so no packet is built.
 */
export interface DescriptionReviewSelfReviewRequiredError {
  readonly code: "SELF_REVIEW_REQUIRED";
  readonly message: string;
  /** The changed paths that are not documentation, sorted. */
  readonly paths: readonly string[];
}

/**
 * A prepare whose outgoing walkthrough comments break a packing rule the fold owns: the review reads those comments
 * under "One fact per sentence", so a machine-decided break is named here, before a pass is spent finding it.
 */
export interface DescriptionReviewSelfReviewPackedError {
  readonly code: "SELF_REVIEW_PACKED";
  readonly message: string;
  /** Each violation, `comments[<index>].body: <what is wrong and the fix>`, in comment order. */
  readonly findings: readonly string[];
}

/** How many changed paths a walkthrough refusal names before it counts the rest. */
const NAMED_PATHS = 3;

/** Builders for the three self-review failures, spread into `DescriptionReviewErrors`. */
export const DescriptionReviewSelfReviewErrors = {
  selfReviewPacked: ({ findings }: { findings: readonly string[] }): DescriptionReviewSelfReviewPackedError => ({
    code: "SELF_REVIEW_PACKED",
    findings,
    message:
      `${String(findings.length)} packing violation(s) in the walkthrough comments this write posts: ` +
      `${findings.join(" ")} Rewrite the --self-review form and run the write verb again. Nothing was prepared and ` +
      "no review was spent.",
  }),
  selfReviewReserved: (pullRequest: {
    owner: string;
    repo: string;
    number: number;
    /** The head the held round was reserved for, or null when the lock is held with no round recorded. */
    heldHeadSha: string | null;
  }): DescriptionReviewSelfReviewReservedError => {
    const { heldHeadSha, number, owner, repo } = pullRequest;
    const locus = selfReviewLocus({ number, owner, repo });
    const held = heldHeadSha === null ? "its lock is held with no round recorded" : `held for head ${heldHeadSha}`;
    const headFlag = heldHeadSha === null ? "" : ` --head ${heldHeadSha}`;
    return {
      code: "SELF_REVIEW_RESERVED",
      locus,
      message:
        `a self-review round for ${locus} is already reserved (${held}), so this write's round would refuse before ` +
        "it resolves the previous one, and that round cannot be read as superseded. A reservation never expires: " +
        "read the pull request's review threads on GitHub, then `slopweaver github self-review release --repo " +
        `${owner}/${repo} --pr ${String(number)}${headFlag}\` and prepare this write again.`,
    };
  },
  selfReviewRequired: ({
    paths,
    why,
  }: {
    paths: readonly string[];
    why: string;
  }): DescriptionReviewSelfReviewRequiredError => {
    const rest = paths.length - NAMED_PATHS;
    const named = paths.slice(0, NAMED_PATHS).join(", ") + (rest > 0 ? ` and ${String(rest)} more` : "");
    return {
      code: "SELF_REVIEW_REQUIRED",
      message:
        `this write posts no inline walkthrough, and the change set touches files that are not documentation ` +
        `(${named}): ${why}. A pull request carries a self-review round, so the review would refuse this packet. ` +
        "Run the write verb again with `--self-review <form>` (`stack push`, `pr update` or `push`), whose refusal " +
        "prints this prepare over a non-empty --comments file. Nothing was prepared and no review was spent.",
      paths,
    };
  },
} as const;
