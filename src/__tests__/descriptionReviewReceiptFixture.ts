/*
 * One fixed description packet, and the preparation, review candidate and receipt over it, shared by the description
 * review's pure tests: `unit/outbound/github/descriptionReview.test.ts` and `descriptionReviewWriteMatch.test.ts`.
 */
import { changeDigestOf, type TreeDeltaEntry } from "../outbound/github/descriptionChangeDigest.js";
import {
  buildDescriptionManifest,
  descriptionReceiptOf,
  manifestSha256Of,
} from "../outbound/github/descriptionReview.js";
import {
  DESCRIPTION_REVIEW_PROPERTY_ID,
  type DescriptionImage,
  type DescriptionReviewComment,
  type DescriptionReviewManifest,
  type DescriptionReviewPreparation,
  type DescriptionWriteManifest,
  EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY,
  type ExistingPullRequestComment,
  type ReviewableDescriptionPreparation,
  type SelfContainedReceipt,
} from "../outbound/github/descriptionReviewTypes.js";
import type { PageReviewCandidate } from "../pages/review.js";

export const IMAGE_A: DescriptionImage = {
  proves: "The connect page loads after consent.",
  receiptId: "upload-a",
  sha256: "a".repeat(64),
  url: "https://github.com/user-attachments/assets/a",
};
export const IMAGE_B: DescriptionImage = {
  proves: "The error no longer appears.",
  receiptId: "upload-b",
  sha256: "b".repeat(64),
  url: "https://github.com/user-attachments/assets/b",
};

/** The tree delta the fixture packet committed, which its manifest's change digest is the digest of. */
export const DELTA: readonly TreeDeltaEntry[] = [
  {
    newBlob: "e".repeat(40),
    newMode: "100644",
    oldBlob: "f".repeat(40),
    oldMode: "100644",
    path: "src/outlook/connect.ts",
    status: "M",
  },
];

/**
 * A manifest over fixed values, with any input overridden.
 *
 * @returns the evidence-free manifest a write over those values sends
 */
export function manifest(
  over: Partial<{
    title: string;
    body: string;
    changeDigest: string;
    rulesSha256: string;
    images: DescriptionImage[];
    comments: DescriptionReviewComment[];
    existingComments: ExistingPullRequestComment[];
  }> = {},
): DescriptionWriteManifest {
  return buildDescriptionManifest({
    baseBranch: "main",
    body: "Outlook connect failed after consent for a personal account.",
    changeDigest: changeDigestOf({ entries: DELTA }),
    comments: [],
    existingComments: [],
    images: [IMAGE_A, IMAGE_B],
    repository: "acme/widgets",
    rulesSha256: "r".repeat(64),
    title: "fix(outlook): keep the session after consent",
    ...over,
  });
}

const PREPARED_BY = { host: "claude-code" as const, id: "a0000006-0000-4000-8000-000000000007" };
export const OTHER_SESSION = { host: "claude-code" as const, id: "a0000008-0000-4000-8000-000000000009" };

/**
 * The preparation a packet over {@link manifest} would have written.
 *
 * @returns a schema-9 preparation, with any field overridden
 */
export function preparation(
  over: Partial<Omit<DescriptionReviewPreparation, "headBranch" | "schemaVersion">> = {},
): ReviewableDescriptionPreparation {
  const built = manifest();
  return {
    baseSha: "1".repeat(40),
    createdAtIso: "2026-11-17T01:00:00.000Z",
    headSha: "2".repeat(40),
    historicalReviewThreadIds: [],
    manifest: built,
    manifestSha256: manifestSha256Of({ manifest: built }),
    preparationId: "prep-1",
    preparedBy: PREPARED_BY,
    schemaVersion: 9,
    ...over,
  };
}

/**
 * A review candidate over the fixture packet.
 *
 * @returns a CLEAN Codex pass under the exact-address property, with any field overridden
 */
export function candidate(over: Partial<PageReviewCandidate> = {}): PageReviewCandidate {
  return {
    baseSha: "1".repeat(40),
    completedAtIso: "2026-11-17T01:05:00.000Z",
    diffSha256: "d".repeat(64),
    evidence: "title ok",
    headSha: "2".repeat(40),
    id: "pass-1",
    pass: "r1",
    property: {
      id: DESCRIPTION_REVIEW_PROPERTY_ID,
      statement: EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY,
    },
    repoRoot: "/h/pr-description-reviews/preparations/prep-1/repo",
    reviewer: "codex",
    summary: "Every claim matches the change set.",
    verdict: "CLEAN",
    ...over,
  };
}

/**
 * A receipt over a manifest, recorded at an instant.
 *
 * @param of the manifest the receipt's review was bound to
 * @returns the self-contained receipt `review-record` would write
 */
export function receipt({
  of,
  verdict = "CLEAN",
  recordedAtIso = "2026-11-17T01:06:00.000Z",
  receiptId = "receipt-1",
}: {
  of: DescriptionReviewManifest;
  verdict?: "CLEAN" | "BROKEN";
  recordedAtIso?: string;
  receiptId?: string;
}): SelfContainedReceipt {
  return descriptionReceiptOf({
    candidate: candidate({ summary: verdict === "CLEAN" ? "all five hold" : "the body says we fixed it", verdict }),
    preparation: preparation({ manifest: of, manifestSha256: manifestSha256Of({ manifest: of }) }),
    receiptId,
    recordedAtIso,
    recordedBy: OTHER_SESSION,
    reviewedExistingComments: [],
    reviewedTreeDelta: DELTA,
  });
}
