/**
 * The description-review domain's failures: preparing the packet a fresh reviewer reads, recording what that
 * reviewer said, and deciding whether a pull-request description may be written on it.
 *
 * One union for this bounded module, per `.claude/rules/error-handling.md`. A caller branches on `code` (a
 * description nobody reviewed is a different failure from one a reviewer found BROKEN) and prints `message`.
 * Nothing here is a policy refusal with a hatch: a description reaches GitHub only over a CLEAN review of its
 * exact bytes, and every message that refuses a write says there is no way around that. The three self-review
 * failures and their builders live in `./descriptionReviewSelfReviewErrors.ts`, the two live-read failures in
 * `./descriptionReviewReadErrors.ts`, the three input failures in `./descriptionReviewInputErrors.ts`, and a false
 * ♻️ comment beside the check that finds it in `./descriptionReviewMovedUnchanged.ts`, and a `--branch` that is not
 * at the head beside its check in `./descriptionReviewHeadBranch.ts`, each spread into the factory here.
 */

import {
  type DescriptionReviewHeadBranchError,
  DescriptionReviewHeadBranchErrors,
} from "./descriptionReviewHeadBranch.js";
import { type DescriptionReviewInputError, DescriptionReviewInputErrors } from "./descriptionReviewInputErrors.js";
import {
  type DescriptionReviewMovedUnchangedError,
  DescriptionReviewMovedUnchangedErrors,
} from "./descriptionReviewMovedUnchanged.js";
import {
  type DescriptionReviewCommentsReadFailedError,
  type DescriptionReviewPullRequestReadFailedError,
  DescriptionReviewReadErrors,
} from "./descriptionReviewReadErrors.js";
import {
  DescriptionReviewSelfReviewErrors,
  type DescriptionReviewSelfReviewPackedError,
  type DescriptionReviewSelfReviewRequiredError,
  type DescriptionReviewSelfReviewReservedError,
} from "./descriptionReviewSelfReviewErrors.js";

/** A flag the verb was given that it cannot act on. */
export interface DescriptionReviewUsageError {
  readonly code: "USAGE";
  readonly message: string;
  readonly problems: readonly string[];
}

/** One of the written rules the packet carries could not be read from the tree it was selected from. */
export interface DescriptionReviewRulesUnreadableError {
  readonly code: "RULES_UNREADABLE";
  readonly message: string;
  readonly path: string;
}

/** A written rule absent at the reviewed head: the change set deleted or renamed it, and no other copy stands in. */
export interface DescriptionReviewRuleAbsentAtHeadError {
  readonly code: "RULE_ABSENT_AT_HEAD";
  readonly message: string;
  readonly path: string;
  readonly headRef: string;
  readonly headSha: string;
}

/** The change set's digest could not be computed from the checkout. */
export interface DescriptionReviewChangeDigestError {
  readonly code: "CHANGE_DIGEST_FAILED";
  readonly message: string;
}

/** A packet could not be built, or one read back is not the shape this domain wrote. */
export interface DescriptionReviewPreparationFailedError {
  readonly code: "PREPARATION_FAILED";
  readonly message: string;
}

/** A text file the packet would commit holds a NUL byte, so the review's diff could not carry it as text. */
export interface DescriptionReviewFileNotTextError {
  readonly code: "FILE_NOT_TEXT";
  readonly message: string;
  readonly path: string;
}

/** A packet already has its one review: this lane takes one pass per distinct packet. */
export interface DescriptionReviewAlreadyReviewedError {
  readonly code: "ALREADY_REVIEWED";
  readonly message: string;
  readonly manifestSha256: string;
  readonly receiptId: string;
}

/** A cited review id that cannot be used: absent, unreadable, or not a conclusive review. */
export interface DescriptionReviewUnusableError {
  readonly code: "REVIEW_UNUSABLE";
  readonly message: string;
  readonly reviewId: string;
}

/** A cited review that judged some other packet, other commits, or a narrower property. */
export interface DescriptionReviewWrongPacketError {
  readonly code: "REVIEW_WRONG_PACKET";
  readonly message: string;
  readonly reviewId: string;
}

/** A review the session that prepared the packet recorded for itself, or one whose sessions cannot be told apart. */
export interface DescriptionReviewerNotFreshError {
  readonly code: "REVIEWER_NOT_FRESH";
  readonly message: string;
}

/** A receipt that could not be written. */
export interface DescriptionReviewReceiptWriteError {
  readonly code: "RECEIPT_WRITE_FAILED";
  readonly message: string;
  readonly path: string;
}

/** A receipt on disk that cannot be read, or that does not describe the packet its file name claims. */
export interface DescriptionReviewReceiptUnreadableError {
  readonly code: "RECEIPT_UNREADABLE";
  readonly message: string;
  readonly path: string;
}

/** No review covers the exact title, body, images, rules and change set the write would send. */
export interface DescriptionReviewMissingError {
  readonly code: "REVIEW_MISSING";
  readonly message: string;
  readonly manifestSha256: string;
  /** What differs from the nearest earlier review of this repository's description, empty when there is none. */
  readonly differences: readonly string[];
  /** One line per retired receipt file the carries' store read passed over, printed above the message. */
  readonly skippedReceipts: readonly string[];
}

/** The review that covers these exact bytes came back BROKEN. */
export interface DescriptionReviewBrokenError {
  readonly code: "REVIEW_BROKEN";
  readonly message: string;
  readonly receiptId: string;
}

/**
 * A thread the CLEAN review was told is history (resolved, or superseded by this write) is live again: unresolved,
 * and not one this write resolves. The digest deliberately did not move, so this is its own refusal.
 */
export interface DescriptionReviewHistoryReactivatedError {
  readonly code: "REVIEW_HISTORY_REACTIVATED";
  readonly message: string;
  readonly receiptId: string;
  /** The reactivated review threads' node ids, sorted. */
  readonly threadIds: readonly string[];
  /** One line per retired receipt file the carry's store read passed over, printed above the message. */
  readonly skippedReceipts: readonly string[];
}

/**
 * The review's evidence ledger does not account for every unit of the packet it judged, so it is no verdict: no
 * receipt is written, the preparation is kept, and the packet's one retry is named.
 */
export interface DescriptionReviewIncompleteError {
  readonly code: "REVIEW_INCOMPLETE";
  readonly message: string;
  readonly reviewId: string;
  /** Every way the ledger fell short, each prefixed INCOMPLETE. */
  readonly problems: readonly string[];
}

/** Every failure of the description-review domain. */
export type DescriptionReviewError =
  | DescriptionReviewIncompleteError
  | DescriptionReviewUsageError
  | DescriptionReviewInputError
  | DescriptionReviewRulesUnreadableError
  | DescriptionReviewRuleAbsentAtHeadError
  | DescriptionReviewChangeDigestError
  | DescriptionReviewCommentsReadFailedError
  | DescriptionReviewPullRequestReadFailedError
  | DescriptionReviewPreparationFailedError
  | DescriptionReviewFileNotTextError
  | DescriptionReviewAlreadyReviewedError
  | DescriptionReviewUnusableError
  | DescriptionReviewWrongPacketError
  | DescriptionReviewerNotFreshError
  | DescriptionReviewReceiptWriteError
  | DescriptionReviewReceiptUnreadableError
  | DescriptionReviewMissingError
  | DescriptionReviewBrokenError
  | DescriptionReviewHistoryReactivatedError
  | DescriptionReviewSelfReviewReservedError
  | DescriptionReviewSelfReviewRequiredError
  | DescriptionReviewSelfReviewPackedError
  | DescriptionReviewMovedUnchangedError
  | DescriptionReviewHeadBranchError;

/** The sentence every write refusal ends on, so no reader goes looking for a hatch that does not exist. */
const NO_HATCH =
  "There is no escape hatch: a description reaches GitHub only over a CLEAN review of these exact bytes.";

/** The leading digits of a digest, enough for a reader to tell two apart. */
const SHORT = 12;

/** Builders for every {@link DescriptionReviewError}, the only way this domain makes one. */
export const DescriptionReviewErrors = {
  alreadyReviewed: ({
    manifestSha256,
    receiptId,
    verdict,
  }: {
    manifestSha256: string;
    receiptId: string;
    verdict: "CLEAN" | "BROKEN";
  }): DescriptionReviewAlreadyReviewedError => ({
    code: "ALREADY_REVIEWED",
    manifestSha256,
    message:
      `packet ${manifestSha256.slice(0, SHORT)}… already has its review (receipt ${receiptId}, ${verdict}). ` +
      (verdict === "CLEAN"
        ? "The write verb sends these exact bytes as they stand; nothing more is owed."
        : "This lane takes one pass per distinct description: change the title, body, comments or images, then prepare again."),
    receiptId,
  }),
  broken: ({ receiptId, summary }: { receiptId: string; summary: string }): DescriptionReviewBrokenError => ({
    code: "REVIEW_BROKEN",
    message:
      `the description review of these exact bytes came back BROKEN (receipt ${receiptId}): ${summary} ` +
      `Fix the description, then prepare and review it again. ${NO_HATCH}`,
    receiptId,
  }),
  changeDigestFailed: ({ detail }: { detail: string }): DescriptionReviewChangeDigestError => ({
    code: "CHANGE_DIGEST_FAILED",
    message: `the change set's digest could not be computed: ${detail}`,
  }),
  fileNotText: ({ path }: { path: string }): DescriptionReviewFileNotTextError => ({
    code: "FILE_NOT_TEXT",
    message: `${path} holds a NUL byte, so the review's diff cannot carry it as text; nothing was prepared`,
    path,
  }),
  historyReactivated: ({
    receiptId,
    skippedReceipts,
    threadIds,
  }: {
    receiptId: string;
    skippedReceipts: readonly string[];
    threadIds: readonly string[];
  }): DescriptionReviewHistoryReactivatedError => ({
    code: "REVIEW_HISTORY_REACTIVATED",
    message:
      `the CLEAN description review (receipt ${receiptId}) read review thread(s) ${threadIds.join(", ")} as history, ` +
      "and they are unresolved again and not resolved by this write, so a comment in them is live and that review " +
      "never judged it. Answer it in the description or the outgoing comments, which makes a new packet, then " +
      `prepare and review it. ${NO_HATCH}`,
    receiptId,
    skippedReceipts,
    threadIds,
  }),
  incomplete: ({
    reviewId,
    problems,
  }: {
    reviewId: string;
    problems: readonly string[];
  }): DescriptionReviewIncompleteError => ({
    code: "REVIEW_INCOMPLETE",
    message:
      `review ${reviewId} is INCOMPLETE, which is no verdict: ${problems.join("; ")}. No receipt was written and the ` +
      `packet is kept. A first attempt's one retry runs over this same packet: the review command \`github pr ` +
      `review-prepare\` printed, with --retry-after-incomplete ${reviewId}; after a retry, a changed description is a new packet.`,
    problems,
    reviewId,
  }),
  missing: ({
    manifestSha256,
    differences,
    skippedReceipts,
  }: {
    manifestSha256: string;
    differences: readonly string[];
    skippedReceipts: readonly string[];
  }): DescriptionReviewMissingError => ({
    code: "REVIEW_MISSING",
    differences,
    manifestSha256,
    message:
      `no description review covers packet ${manifestSha256.slice(0, SHORT)}… (the exact title, body, images, ` +
      "written rules and change set this write sends)" +
      (differences.length === 0
        ? ". "
        : `; against the last review of this repository's description, ${differences.join(", ")}. `) +
      "Run `slopweaver github pr review-prepare` over the exact title and body this verb sends, have a fresh " +
      `reviewer take the pass, then \`slopweaver github pr review-record\`. ${NO_HATCH}`,
    skippedReceipts,
  }),
  notFresh: ({ why }: { why: string }): DescriptionReviewerNotFreshError => ({
    code: "REVIEWER_NOT_FRESH",
    message: `the review is not from a fresh reviewer: ${why}`,
  }),
  preparationFailed: ({ detail }: { detail: string }): DescriptionReviewPreparationFailedError => ({
    code: "PREPARATION_FAILED",
    message: `description review packet: ${detail}`,
  }),
  receiptUnreadable: ({ path, detail }: { path: string; detail: string }): DescriptionReviewReceiptUnreadableError => ({
    code: "RECEIPT_UNREADABLE",
    message:
      `description review receipt ${path}: ${detail}. Every description write and unit carry reads every stored ` +
      "receipt, so this one file refuses them all until it reads or is moved out of the receipts directory; moving " +
      "it aside costs only the review it held, which a fresh `github pr review-prepare` replaces",
    path,
  }),
  receiptWriteFailed: ({ path, detail }: { path: string; detail: string }): DescriptionReviewReceiptWriteError => ({
    code: "RECEIPT_WRITE_FAILED",
    message: `description review receipt ${path} could not be written: ${detail}`,
    path,
  }),
  ruleAbsentAtHead: ({
    path,
    headRef,
    headSha,
  }: {
    path: string;
    headRef: string;
    headSha: string;
  }): DescriptionReviewRuleAbsentAtHeadError => ({
    code: "RULE_ABSENT_AT_HEAD",
    headRef,
    headSha,
    message:
      `written rule ${path} is absent at the head under review (ref ${JSON.stringify(headRef)}, commit ${headSha}), ` +
      "so no packet can be judged against it; the installed copy is never substituted. Restore the file at that " +
      "path, or land the change to the rule list first.",
    path,
  }),
  rulesUnreadable: ({
    path,
    source,
    detail,
  }: {
    path: string;
    source: string;
    detail: string;
  }): DescriptionReviewRulesUnreadableError => ({
    code: "RULES_UNREADABLE",
    message: `written rule ${path} cannot be read from ${source}: ${detail}`,
    path,
  }),
  unusable: ({ reviewId, why }: { reviewId: string; why: string }): DescriptionReviewUnusableError => ({
    code: "REVIEW_UNUSABLE",
    message: `review ${reviewId} cannot be recorded: ${why}`,
    reviewId,
  }),
  ...DescriptionReviewSelfReviewErrors,
  ...DescriptionReviewMovedUnchangedErrors,
  ...DescriptionReviewHeadBranchErrors,
  ...DescriptionReviewReadErrors,
  ...DescriptionReviewInputErrors,
  usage: ({ problems }: { problems: readonly string[] }): DescriptionReviewUsageError => ({
    code: "USAGE",
    message: problems.join("; "),
    problems,
  }),
  wrongPacket: ({ reviewId, why }: { reviewId: string; why: string }): DescriptionReviewWrongPacketError => ({
    code: "REVIEW_WRONG_PACKET",
    message: `review ${reviewId} is not a review of this packet: ${why}`,
    reviewId,
  }),
} as const;
