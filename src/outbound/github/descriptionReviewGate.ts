/**
 * The check a write verb makes immediately before it sends a pull-request description: does a CLEAN description
 * review cover exactly the title, body, the inline comments the same write posts, the comments already on the pull
 * request, the images, the written rules and the change set about to go out?
 *
 * `github stack push` and `github pr update` call {@link requireCleanDescriptionReview} after the body is rendered
 * and every gate on it has passed, and before the provider mutation. It recomputes the manifest from what the
 * verb is about to send rather than trusting any id the author passes, so there is nothing to cite and nothing to
 * get wrong: the newest receipt over the exact bytes decides, or none is there. A receipt also binds the evidence the
 * author cited, which a write never sees, so the write matches on everything else and the newest such review stands
 * for the description: a BROKEN review answered by citing the missing record is superseded by the CLEAN one after it.
 * There is no hatch. A
 * review of these bytes that came back BROKEN refuses exactly like a missing one, because acknowledging a broken
 * review would publish the very thing the review found.
 *
 * Two exceptions to "the exact bytes", never combined, and the write prints which it rode: a description
 * byte-identical to one reviewed CLEAN is not reviewed again over a change set making the same edit over a moved
 * base, or one that moved only in unnamed Markdown outside the judged trees (`./descriptionReviewCarry.ts`,
 * `./descriptionReviewMateriality.ts`), nor over comments that moved only in threads GitHub reports resolved or this
 * write resolves, or because the round of inline comments the review read was posted byte for byte
 * (`./descriptionReviewCommentCarry.ts`).
 */
import { err, ok, type Result } from "#lib/result.js";

import { type ChangeDigestReading, changePatch, computeChangeDigest } from "./descriptionChangeDigest.js";
import { type DescriptionPatchEvidence, descriptionPatchEvidenceOf } from "./descriptionPatchEvidence.js";
import {
  buildDescriptionManifest,
  manifestDifferences,
  manifestSha256Of,
  nearestReceipt,
  rulesSha256Of,
} from "./descriptionReview.js";
import { carriedCleanReview } from "./descriptionReviewCarry.js";
import { commentCarriedReview } from "./descriptionReviewCommentCarry.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import { reactivatedHistoryThreadIds } from "./descriptionReviewHistory.js";
import { readEveryReceipt, skippedDescriptionReviewReceiptLine } from "./descriptionReviewReceiptListing.js";
import { descriptionRulesSourceFor, readDescriptionRules } from "./descriptionReviewRules.js";
import type {
  DescriptionImage,
  DescriptionReviewComment,
  DescriptionReviewReceipt,
  DescriptionRulesOrigin,
  DescriptionWriteManifest,
  ExistingPullRequestComment,
} from "./descriptionReviewTypes.js";
import { newestReceiptForWrite } from "./descriptionReviewWriteMatch.js";

/** What a description about to be written is, in the terms a review binds. */
export interface DescriptionUnderReview {
  /** `owner/name`. */
  readonly repository: string;
  /** The branch the pull request merges into. */
  readonly baseBranch: string;
  /** The checkout holding the pull request's branch. */
  readonly repoDir: string;
  /** A ref `repoDir` resolves for the base (e.g. `origin/main`); the merge base is taken against it. */
  readonly baseRef: string;
  /** The commit the description describes (e.g. `HEAD`, or the stack entry's branch). */
  readonly headRef: string;
  /** The exact title the write sends. */
  readonly title: string;
  /** The exact body bytes the write sends. */
  readonly body: string;
  /** Every image the body shows. */
  readonly images: readonly DescriptionImage[];
  /** Every inline comment the same write posts, exactly as GitHub receives it; `[]` when it posts none. */
  readonly comments: readonly DescriptionReviewComment[];
  /**
   * Every comment already on the pull request, read whole, each thread this write resolves marked superseded; `[]`
   * for one not yet opened. Only the fields `existingCommentsDigestText` keeps are bound; the thread history is
   * judged by {@link historyStillHolds}.
   */
  readonly existingComments: readonly ExistingPullRequestComment[];
  /**
   * The running CLI's tree (`installedRulesRoot()` in production), read for the rules only when the repository is
   * not this source repository, whose rules are read at the head under review (`./descriptionReviewRules.ts`).
   */
  readonly installedRulesRoot: string;
}

/**
 * The manifest of what a write sends, with the readings it was built from. Evidence-free: a write never sees the
 * evidence, and `review-prepare` completes it with what the author cites (`./descriptionReviewEvidenceDigest.ts`).
 */
export interface DescriptionManifestReading {
  readonly manifest: DescriptionWriteManifest;
  /** The digest of {@link DescriptionManifestReading.manifest}: what a refusal names, never a receipt's file name. */
  readonly writeManifestSha256: string;
  readonly change: ChangeDigestReading;
  /** The change set's patch, read once: the packet stores its text, a carry compares its evidence. */
  readonly patch: { readonly text: string; readonly evidence: DescriptionPatchEvidence };
  readonly rules: readonly { readonly path: string; readonly contents: string }[];
  /** The tree the rules were read from, which the packet README names. */
  readonly rulesOrigin: DescriptionRulesOrigin;
}

/**
 * Read the rules and the change set, and build the manifest a review of this description is bound to.
 *
 * @param description what is about to be written, and where its change set lives
 * @returns the manifest and the readings behind it, or why one could not be read
 */
export function descriptionManifestFor({
  description,
}: {
  description: DescriptionUnderReview;
}): Result<DescriptionManifestReading, DescriptionReviewError> {
  const change = computeChangeDigest({
    baseRef: description.baseRef,
    headRef: description.headRef,
    repoDir: description.repoDir,
  });
  if (change.isErr()) {
    return err(change.error);
  }
  const { entries, headSha, mergeBaseSha } = change.value;
  const patch = changePatch({ headSha, mergeBaseSha, repoDir: description.repoDir }).andThen((text) =>
    descriptionPatchEvidenceOf({ entries, patch: text })
      .map((evidence) => ({ evidence, text }))
      .mapErr((mismatch) => DescriptionReviewErrors.changeDigestFailed({ detail: mismatch.message })),
  );
  if (patch.isErr()) {
    return err(patch.error);
  }
  // The rules are read at the commit the change digest resolved, never the ref again: a ref that moved in between
  // would pair one commit's change set with another's rules.
  const source = descriptionRulesSourceFor({
    headRef: description.headRef,
    headSha: change.value.headSha,
    installedRoot: description.installedRulesRoot,
    repoDir: description.repoDir,
    repository: description.repository,
  });
  const rules = readDescriptionRules({ source });
  if (rules.isErr()) {
    return err(rules.error);
  }
  const manifest = buildDescriptionManifest({
    baseBranch: description.baseBranch,
    body: description.body,
    changeDigest: change.value.changeDigest,
    comments: description.comments,
    existingComments: description.existingComments,
    images: description.images,
    repository: description.repository,
    rulesSha256: rulesSha256Of({ files: rules.value.files }),
    title: description.title,
  });
  return ok({
    change: change.value,
    manifest,
    patch: patch.value,
    rules: rules.value.files,
    rulesOrigin: rules.value.origin,
    writeManifestSha256: manifestSha256Of({ manifest }),
  });
}

/**
 * The CLEAN review that opens a write: one over these exact bytes, or an earlier review of the same description
 * carried over a change set that moved only immaterially (`./descriptionReviewMateriality.ts`) or over comments that
 * moved only in history or by the reviewed round being posted (`./descriptionReviewCommentCarry.ts`), with the one
 * line the write prints saying so.
 */
export type DescriptionReviewAdmission =
  | { readonly kind: "exact"; readonly receipt: DescriptionReviewReceipt }
  | {
      readonly kind: "carried";
      readonly receipt: DescriptionReviewReceipt;
      readonly notice: string;
      /** One line per retired receipt file the store read passed over, never a candidate. */
      readonly skippedReceipts: readonly string[];
    };

/**
 * The threads a receipt's reviewer was told are history. A schema-2 receipt predates the packet carrying history, so
 * its reviewer saw every comment as live and was told nothing is history.
 *
 * @returns the thread node ids the receipt records
 */
export function reviewedHistoricalThreadIds({ receipt }: { receipt: DescriptionReviewReceipt }): readonly string[] {
  if (receipt.schemaVersion === 2) {
    return [];
  }
  return receipt.historicalReviewThreadIds;
}

/**
 * What the receipt store says about one description: the CLEAN review that opens a write of it, or why none does,
 * always with the receipt behind that answer, so a read-only status names the same receipt the gate decided on.
 */
export type DescriptionReviewCoverage =
  | DescriptionReviewAdmission
  /** A receipt over these exact bytes came back BROKEN; nothing older is reached behind it. */
  | { readonly kind: "broken"; readonly receipt: DescriptionReviewReceipt }
  /** An exact or carried CLEAN review whose history threads are live again, so it no longer covers the write. */
  | {
      readonly kind: "history-reactivated";
      readonly receipt: DescriptionReviewReceipt;
      readonly threadIds: readonly string[];
      readonly skippedReceipts: readonly string[];
    }
  /** No receipt covers the description; `nearest` is the newest one over the same repository and base, if any. */
  | {
      readonly kind: "missing";
      readonly manifestSha256: string;
      readonly nearest: DescriptionReviewReceipt | undefined;
      readonly differences: readonly string[];
      readonly skippedReceipts: readonly string[];
    };

/** An admission, unless a thread its review read as history is live again. */
function coverageAfterHistory({
  admission,
  currentComments,
}: {
  admission: DescriptionReviewAdmission;
  currentComments: readonly ExistingPullRequestComment[];
}): DescriptionReviewCoverage {
  const threadIds = reactivatedHistoryThreadIds({
    currentComments,
    reviewedHistoricalThreadIds: reviewedHistoricalThreadIds({ receipt: admission.receipt }),
  });
  if (threadIds.length === 0) {
    return admission;
  }
  if (admission.kind === "carried") {
    return {
      kind: "history-reactivated",
      receipt: admission.receipt,
      skippedReceipts: admission.skippedReceipts,
      threadIds,
    };
  }
  return { kind: "history-reactivated", receipt: admission.receipt, skippedReceipts: [], threadIds };
}

/** A coverage as the write verbs read it: the admission that opens the write, or the refusal naming why not. */
function admissionOfCoverage({
  coverage,
}: {
  coverage: DescriptionReviewCoverage;
}): Result<DescriptionReviewAdmission, DescriptionReviewError> {
  switch (coverage.kind) {
    case "exact":
    case "carried": {
      return ok(coverage);
    }
    case "broken": {
      const { receiptId, summary } = coverage.receipt;
      return err(DescriptionReviewErrors.broken({ receiptId, summary }));
    }
    case "history-reactivated": {
      const { receipt, skippedReceipts, threadIds } = coverage;
      return err(
        DescriptionReviewErrors.historyReactivated({ receiptId: receipt.receiptId, skippedReceipts, threadIds }),
      );
    }
    case "missing": {
      const { differences, manifestSha256, skippedReceipts } = coverage;
      return err(DescriptionReviewErrors.missing({ differences, manifestSha256, skippedReceipts }));
    }
    default: {
      const unhandled: never = coverage;
      return unhandled;
    }
  }
}

/**
 * Keep an admission only while every thread its review read as history still is: refuse when one is live again.
 *
 * @param admission the CLEAN review an exact or carried match found
 * @param currentComments the comments as the write reads them now, superseded marks applied
 * @returns the admission, or the reactivated threads' refusal
 */
export function historyStillHolds({
  admission,
  currentComments,
}: {
  admission: DescriptionReviewAdmission;
  currentComments: readonly ExistingPullRequestComment[];
}): Result<DescriptionReviewAdmission, DescriptionReviewError> {
  return admissionOfCoverage({ coverage: coverageAfterHistory({ admission, currentComments }) });
}

/** The coverage of a description no receipt covers exactly: a carried CLEAN review, or the nearest and why not. */
function coverageWithoutExactReceipt({
  home,
  description,
  reading,
  receipts,
  skippedReceipts,
}: {
  home: string;
  description: DescriptionUnderReview;
  reading: DescriptionManifestReading;
  /** The store's strict listing the exact match was decided over; both carries read the same one. */
  receipts: readonly DescriptionReviewReceipt[];
  /** One line per retired receipt file that listing passed over. */
  skippedReceipts: readonly string[];
}): DescriptionReviewCoverage {
  const { manifest, writeManifestSha256, change } = reading;
  const currentComments = description.existingComments;
  // A comment change carries only when it is history or the reviewed round posted, and nothing else moved; a change set
  // that moved too is never carried on both grounds at once, because each carry requires the other's field to match.
  const commentCarried = commentCarriedReview({ currentComments, receipts, want: manifest });
  if (commentCarried.kind === "carried") {
    const { notice, receipt } = commentCarried;
    return coverageAfterHistory({ admission: { kind: "carried", notice, receipt, skippedReceipts }, currentComments });
  }
  const carried = carriedCleanReview({
    claims: {
      body: description.body,
      commentBodies: description.comments.map((comment) => comment.body),
      imageProofs: description.images.map((image) => image.proves),
      title: description.title,
    },
    current: { entries: change.entries, patch: reading.patch.evidence },
    home,
    receipts,
    want: manifest,
  });
  if (carried.kind === "carried") {
    const { notice, receipt } = carried;
    return coverageAfterHistory({ admission: { kind: "carried", notice, receipt, skippedReceipts }, currentComments });
  }
  const nearest = nearestReceipt({ receipts, want: manifest });
  const differences = nearest === undefined ? [] : manifestDifferences({ have: nearest.manifest, want: manifest });
  return {
    differences: [...differences, ...commentCarried.reasons, ...carried.reasons],
    kind: "missing",
    manifestSha256: writeManifestSha256,
    nearest,
    skippedReceipts,
  };
}

/**
 * Read the rules, the change set and the receipt store, and say which review covers this description, if any.
 *
 * The NEWEST receipt over exactly what the write sends decides first, whatever evidence its review read, so a BROKEN
 * one refuses whatever an earlier review said and a CLEAN one over repaired evidence answers an earlier BROKEN; only
 * when none matches is an earlier CLEAN review of the same description considered for carrying, over history-only
 * comment changes first and an immaterial change set second. The store is listed once, strictly: one receipt that does
 * not read refuses rather than letting an older one decide. It writes nothing: the gate and `github pr review-status`
 * both read it.
 *
 * @param home the state home holding the receipts
 * @param description what is about to be written, and where its change set lives
 * @returns the coverage and the manifest reading it was decided over, or why either could not be read
 */
export function assessDescriptionReview({
  home,
  description,
}: {
  home: string;
  description: DescriptionUnderReview;
}): Result<
  { readonly coverage: DescriptionReviewCoverage; readonly reading: DescriptionManifestReading },
  DescriptionReviewError
> {
  const reading = descriptionManifestFor({ description });
  if (reading.isErr()) {
    return err(reading.error);
  }
  // A retired file covers nothing, so the listing passes over it and every coverage names it, never refusing on it.
  const listing = readEveryReceipt({ home });
  if (listing.isErr()) {
    return err(listing.error);
  }
  const { receipts, skipped } = listing.value;
  const exact = newestReceiptForWrite({ receipts, want: reading.value.manifest });
  if (exact === undefined) {
    const skippedReceipts = skipped.map((one) => skippedDescriptionReviewReceiptLine({ skipped: one }));
    return ok({
      coverage: coverageWithoutExactReceipt({ description, home, reading: reading.value, receipts, skippedReceipts }),
      reading: reading.value,
    });
  }
  if (exact.verdict !== "CLEAN") {
    return ok({ coverage: { kind: "broken", receipt: exact }, reading: reading.value });
  }
  const coverage = coverageAfterHistory({
    admission: { kind: "exact", receipt: exact },
    currentComments: description.existingComments,
  });
  return ok({ coverage, reading: reading.value });
}

/**
 * Refuse a description write that no CLEAN description review covers.
 *
 * Call it immediately before the provider mutation, with the exact title and body bytes the mutation sends. The
 * decision is {@link assessDescriptionReview}'s; this reads it as a write does.
 *
 * @param home the state home holding the receipts
 * @param description what is about to be written, and where its change set lives
 * @returns the CLEAN review that opens the write, or why the write may not go out
 */
export function requireCleanDescriptionReview({
  home,
  description,
}: {
  home: string;
  description: DescriptionUnderReview;
}): Result<DescriptionReviewAdmission, DescriptionReviewError> {
  return assessDescriptionReview({ description, home }).andThen(({ coverage }) => admissionOfCoverage({ coverage }));
}
