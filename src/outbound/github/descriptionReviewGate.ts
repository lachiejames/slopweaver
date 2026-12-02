/**
 * The check a write verb makes immediately before it sends a pull-request description: does a CLEAN description
 * review cover exactly the title, body, the inline comments the same write posts, the comments already on the pull
 * request, the images, the written rules and the change set about to go out?
 *
 * `github stack push` and `github pr update` call {@link requireCleanDescriptionReview} after the body is rendered
 * and every gate on it has passed, and before the provider mutation. It recomputes the manifest from what the
 * verb is about to send rather than trusting any id the author passes, so there is nothing to cite and nothing to
 * get wrong: the receipt is found by the digest of the exact bytes, or it is not there. There is no hatch. A
 * review of these bytes that came back BROKEN refuses exactly like a missing one, because acknowledging a broken
 * review would publish the very thing the review found.
 *
 * Two exceptions to "the exact bytes", never combined, and the write prints which it rode: a description
 * byte-identical to one reviewed CLEAN is not reviewed again over a change set making the same edit over a moved
 * base, or one that moved only in unnamed Markdown outside the judged trees (`./descriptionReviewCarry.ts`,
 * `./descriptionReviewMateriality.ts`), nor over existing
 * comments that moved only in threads GitHub reports resolved or this write resolves
 * (`./descriptionReviewHistoryCarry.ts`).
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
import { carriedFromStore } from "./descriptionReviewCarry.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import { reactivatedHistoryThreadIds } from "./descriptionReviewHistory.js";
import { historyCarriedFromStore } from "./descriptionReviewHistoryCarry.js";
import { readCarriableExactReceipt } from "./descriptionReviewReceiptListing.js";
import { descriptionRulesSourceFor, readDescriptionRules } from "./descriptionReviewRules.js";
import { listReadableReceipts } from "./descriptionReviewStore.js";
import type {
  DescriptionImage,
  DescriptionReviewComment,
  DescriptionReviewManifest,
  DescriptionReviewReceipt,
  DescriptionRulesOrigin,
  ExistingPullRequestComment,
} from "./descriptionReviewTypes.js";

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

/** The manifest of a description, with the readings it was built from. */
export interface DescriptionManifestReading {
  readonly manifest: DescriptionReviewManifest;
  readonly manifestSha256: string;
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
    manifestSha256: manifestSha256Of({ manifest }),
    patch: patch.value,
    rules: rules.value.files,
    rulesOrigin: rules.value.origin,
  });
}

/**
 * The CLEAN review that opens a write: one over these exact bytes, or an earlier review of the same description
 * carried over a change set that moved only immaterially (`./descriptionReviewMateriality.ts`) or over comments that
 * moved only in history (`./descriptionReviewHistoryCarry.ts`), with the one line the write prints saying so.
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
}: {
  home: string;
  description: DescriptionUnderReview;
  reading: DescriptionManifestReading;
}): DescriptionReviewCoverage {
  const { manifest, manifestSha256, change } = reading;
  const currentComments = description.existingComments;
  // A comment change carries only when it is history alone and nothing else moved; a change set that moved too is never
  // carried on both grounds at once, because each carry requires the other's field to match exactly.
  const history = historyCarriedFromStore({ currentComments, home, want: manifest });
  const historyCarried = history.decision;
  if (historyCarried.kind === "carried") {
    const { notice, receipt } = historyCarried;
    const { skippedReceipts } = history;
    return coverageAfterHistory({ admission: { kind: "carried", notice, receipt, skippedReceipts }, currentComments });
  }
  const changed = carriedFromStore({
    claims: {
      body: description.body,
      commentBodies: description.comments.map((comment) => comment.body),
      imageProofs: description.images.map((image) => image.proves),
      title: description.title,
    },
    current: { entries: change.entries, patch: reading.patch.evidence },
    home,
    want: manifest,
  });
  const carried = changed.decision;
  if (carried.kind === "carried") {
    const { notice, receipt } = carried;
    const { skippedReceipts } = changed;
    return coverageAfterHistory({ admission: { kind: "carried", notice, receipt, skippedReceipts }, currentComments });
  }
  const nearest = nearestReceipt({ receipts: listReadableReceipts({ home }), want: manifest });
  const differences = nearest === undefined ? [] : manifestDifferences({ have: nearest.manifest, want: manifest });
  return {
    differences: [...differences, ...historyCarried.reasons, ...carried.reasons],
    kind: "missing",
    manifestSha256,
    nearest,
    // Both carries read the same store, so each retired file is named once.
    skippedReceipts: [...new Set([...history.skippedReceipts, ...changed.skippedReceipts])],
  };
}

/**
 * Read the rules, the change set and the receipt store, and say which review covers this description, if any.
 *
 * A receipt over these exact bytes decides first, so a BROKEN one refuses whatever an earlier review said; only on a
 * miss is an earlier CLEAN review of the same description considered for carrying, over history-only comment changes
 * first and an immaterial change set second. It writes nothing: the gate and `github pr review-status` both read it.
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
  // A retired file stored under this digest covers nothing, so the carries decide and name it, never refuse on it.
  const receipt = readCarriableExactReceipt({ home, manifestSha256: reading.value.manifestSha256 });
  if (receipt.isErr()) {
    return err(receipt.error);
  }
  const exact = receipt.value;
  if (exact === undefined) {
    return ok({
      coverage: coverageWithoutExactReceipt({ description, home, reading: reading.value }),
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
