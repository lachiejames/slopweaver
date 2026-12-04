/*
 * The synthetic units, manifests, readings and carry sources the per-unit carry's unit test builds its cases from.
 * Synthetic values only.
 */
import type { TreeDeltaEntry } from "../outbound/github/descriptionChangeDigest.js";
import type { DescriptionPatchEvidence, DescriptionPatchReading } from "../outbound/github/descriptionPatchEvidence.js";
import { buildDescriptionManifest } from "../outbound/github/descriptionReview.js";
import {
  type DescriptionReviewComment,
  type DescriptionReviewManifest,
  type DescriptionWriteManifest,
  type ExistingPullRequestComment,
  type ReviewedDescriptionUnit,
  SIX_CHECK_CARRY_DEPENDENCIES,
  type UnitCarryDependency,
} from "../outbound/github/descriptionReviewTypes.js";
import type { FreshReviewedUnit } from "../outbound/github/descriptionReviewUnitCarry.js";
import type { UnitCarryContext, UnitLedgerSource } from "../outbound/github/descriptionReviewUnitCarryEvidence.js";

/** What each of the six checks must share with a source before it carries, as `review-record` passes it. */
export const DEPENDENCIES: readonly UnitCarryDependency[] = SIX_CHECK_CARRY_DEPENDENCIES;

const OK6 = ["ok", "ok", "ok", "ok", "ok", "ok"] as const;

/**
 * A manifest over `body`, every evidence field fixed unless overridden.
 *
 * @returns the manifest
 */
export function manifestOf({
  body = "A body.",
  title = "fix: a title",
  changeDigest = "c".repeat(64),
  rulesSha256 = "r".repeat(64),
  repository = "acme/widgets",
  comments = [],
  existingComments = [],
}: {
  body?: string;
  title?: string;
  changeDigest?: string;
  rulesSha256?: string;
  repository?: string;
  comments?: readonly DescriptionReviewComment[];
  existingComments?: readonly ExistingPullRequestComment[];
} = {}): DescriptionWriteManifest {
  return buildDescriptionManifest({
    baseBranch: "main",
    body,
    changeDigest,
    comments,
    existingComments,
    images: [],
    repository,
    rulesSha256,
    title,
  });
}

/** The patch evidence every reading shares unless overridden. */
export const PATCH: DescriptionPatchEvidence = { binaryPaths: [], patchIdentitySha256: "e".repeat(64) };

/** The edit a fresh review read after a one-file fix moved the change set under an unchanged description. */
export const MOVED_PATCH: DescriptionPatchEvidence = { ...PATCH, patchIdentitySha256: "f".repeat(64) };

/** One text edit to `src/a.ts`, its base side as given: a rebase moves both blobs and keeps the edit. */
const editOver = ({ oldBlob, newBlob }: { oldBlob: string; newBlob: string }): TreeDeltaEntry => ({
  newBlob,
  newMode: "100644",
  oldBlob,
  oldMode: "100644",
  path: "src/a.ts",
  status: "M",
});

/** The edit as an earlier review read it. */
export const REVIEWED_EDIT = editOver({ newBlob: "2".repeat(40), oldBlob: "1".repeat(40) });

/** The same edit after a rebase moved both of its blobs. */
export const REBASED_EDIT = editOver({ newBlob: "4".repeat(40), oldBlob: "3".repeat(40) });

/** The evidence a fresh review reads, unless a case overrides it. */
export const CONTEXT: UnitCarryContext = {
  change: { entries: [REVIEWED_EDIT], patch: PATCH },
  existingComments: [],
  manifest: manifestOf({ body: "fresh body" }),
  packetReadmeSha256: "a".repeat(64),
  preparationSchemaVersion: 8,
};

/**
 * A fresh unit, all ok unless `broken` names 1-based checks, with a reason exactly when one is broken.
 *
 * @returns the unit
 */
export function fresh({
  id,
  text,
  broken = [],
}: {
  id: string;
  text: string;
  broken?: readonly number[];
}): FreshReviewedUnit {
  const checks = OK6.map((status, index) => (broken.includes(index + 1) ? "broken" : status));
  return { checks, id, text, why: broken.length === 0 ? null : `reason for ${id}` };
}

/**
 * A stored unit, all ok unless `broken` names 1-based checks.
 *
 * @returns the unit
 */
export function stored({
  id,
  text,
  broken = [],
}: {
  id: string;
  text: string;
  broken?: readonly number[];
}): ReviewedDescriptionUnit {
  return { checks: OK6.map((status, index) => (broken.includes(index + 1) ? "broken" : status)), id, text };
}

/**
 * A schema-6 source over the same evidence as {@link CONTEXT} unless overridden; a schema-7 one, bound to the edit it
 * read, when `reviewedChange` is given.
 *
 * @returns the source
 */
export function source({
  receiptId = "R_1",
  recordedAtIso = "2026-11-30T01:00:00Z",
  units,
  manifest = manifestOf({ body: "older body" }),
  preparationSchemaVersion = 8,
  packetReadmeSha256 = "a".repeat(64),
  reviewedChange,
  reviewedExistingComments = [],
}: {
  receiptId?: string;
  recordedAtIso?: string;
  units: readonly ReviewedDescriptionUnit[];
  manifest?: DescriptionReviewManifest;
  preparationSchemaVersion?: number;
  packetReadmeSha256?: string;
  reviewedChange?: DescriptionPatchReading;
  reviewedExistingComments?: readonly ExistingPullRequestComment[];
}): UnitLedgerSource {
  const fields = {
    manifest,
    packetReadmeSha256,
    preparationSchemaVersion,
    receiptId,
    recordedAtIso,
    reviewedExistingComments,
    reviewedUnitLedger: units,
  };
  if (reviewedChange === undefined) {
    return { ...fields, kind: "digest-bound" };
  }
  return { ...fields, kind: "patch-bound", reviewedChange };
}
