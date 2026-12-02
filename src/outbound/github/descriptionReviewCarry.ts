/**
 * The effectful half of carrying an earlier CLEAN description review over a change set that moved only
 * immaterially (`./descriptionReviewMateriality.ts` decides; this reads). A schema-7 receipt also carries the
 * evidence of the patch its reviewer read, so the same edit over a moved base carries from the receipt alone.
 *
 * A schema-4 receipt carries the tree delta its reviewer read, re-hashed to its own change digest when it was decoded,
 * so carrying one reads nothing but the receipt: its packet repository is gone once `review-record` released it. An
 * earlier receipt stores only the digest, so its delta is recovered from the packet repository its preparation
 * committed (`./descriptionReviewDelta.ts`), never the working tree and never the other commit as a fallback. A
 * preparation that is gone, a packet that does not read, a line that does not parse, or a digest that does not
 * reproduce (a path carrying a newline is one) all fail closed: the write asks for a fresh review and says which read
 * failed.
 */
import { join } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import type { TreeDeltaEntry } from "./descriptionChangeDigest.js";
import type { DescriptionPatchReading } from "./descriptionPatchEvidence.js";
import { readPacketTreeDelta } from "./descriptionReviewDelta.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import {
  carriedReviewNotice,
  type DescriptionClaimText,
  decideDescriptionMateriality,
  identicalPatchCarryNotice,
  sameDescriptionInputs,
} from "./descriptionReviewMateriality.js";
import { readEveryReceipt, skippedDescriptionReviewReceiptLine } from "./descriptionReviewReceiptListing.js";
import { PACKET_REPO_DIRNAME, preparationsDirectory, readPreparationAtRoot } from "./descriptionReviewStore.js";
import type { DescriptionReviewManifest, DescriptionReviewReceipt } from "./descriptionReviewTypes.js";

/**
 * Recover the tree delta an earlier receipt's review read: from the receipt itself at schema 4, else from the packet
 * commit its preparation's schema names.
 *
 * @param home the state home holding the preparations
 * @param receipt the earlier receipt
 * @returns the entries, re-hashed to the receipt's own change digest, or why they cannot be trusted
 */
function readReviewedTreeDelta({
  home,
  receipt,
}: {
  home: string;
  receipt: DescriptionReviewReceipt;
}): Result<readonly TreeDeltaEntry[], DescriptionReviewError> {
  if (
    receipt.schemaVersion === 4 ||
    receipt.schemaVersion === 5 ||
    receipt.schemaVersion === 6 ||
    receipt.schemaVersion === 7
  ) {
    return ok(receipt.reviewedTreeDelta);
  }
  const repoRoot = join(preparationsDirectory({ home }), receipt.preparationId, PACKET_REPO_DIRNAME);
  const preparation = readPreparationAtRoot({ home, repoRoot });
  if (preparation.isErr()) {
    return err(preparation.error);
  }
  if (preparation.value === undefined || preparation.value.manifestSha256 !== receipt.manifestSha256) {
    return err(
      DescriptionReviewErrors.preparationFailed({
        detail: `preparation ${receipt.preparationId} is not the packet receipt ${receipt.receiptId} reviewed`,
      }),
    );
  }
  return readPacketTreeDelta({ preparation: preparation.value, repoRoot });
}

/** An earlier CLEAN review carried over this write, or the reasons none is. */
export type CarriedReview =
  | { readonly kind: "carried"; readonly receipt: DescriptionReviewReceipt; readonly notice: string }
  | { readonly kind: "none"; readonly reasons: readonly string[] };

/**
 * A carry decided over the whole store, with a line naming each retired receipt file the store read passed over. A
 * passed-over file is never a candidate, so it can neither carry nor refuse; it is only named.
 */
export interface StoreCarriedReview {
  readonly decision: CarriedReview;
  readonly skippedReceipts: readonly string[];
}

/**
 * Decide a carry over the store's strict listing: its readable receipts decide, and each retired file it passed over
 * is named beside the decision; a listing that does not read carries nothing and names the file that refused it.
 *
 * @param home the state home holding the receipts
 * @param decide the carry over the readable receipts
 * @returns the decision, with a line per retired file the listing passed over
 */
export function carryOverStore({
  home,
  decide,
}: {
  home: string;
  decide: (receipts: readonly DescriptionReviewReceipt[]) => CarriedReview;
}): StoreCarriedReview {
  const listing = readEveryReceipt({ home });
  if (listing.isErr()) {
    return {
      decision: {
        kind: "none",
        reasons: [`a stored description review does not read, so none is carried (${listing.error.message})`],
      },
      skippedReceipts: [],
    };
  }
  return {
    decision: decide(listing.value.receipts),
    skippedReceipts: listing.value.skipped.map((skipped) => skippedDescriptionReviewReceiptLine({ skipped })),
  };
}

/**
 * Find the earlier review of this same description and decide whether it still covers the change set this write
 * sends. Only the NEWEST receipt over the same inputs is a candidate: a BROKEN one there refuses rather than
 * reaching behind it for an older CLEAN, and any read that fails refuses too.
 *
 * @param home the state home holding the receipts' preparations
 * @param want the manifest the write would send, which no receipt covers exactly
 * @param current the tree delta the write would send, with its patch's evidence
 * @param claims the description's authored text
 * @param receipts every readable receipt in the store
 * @returns the carried receipt with the line the write prints, or why the write needs a fresh review
 */
export function carriedCleanReview({
  home,
  want,
  current,
  claims,
  receipts,
}: {
  home: string;
  want: DescriptionReviewManifest;
  current: DescriptionPatchReading;
  claims: DescriptionClaimText;
  receipts: readonly DescriptionReviewReceipt[];
}): CarriedReview {
  const newest = receipts
    .filter((one) => sameDescriptionInputs({ reviewed: one.manifest, want }))
    .toSorted(
      (left, right) =>
        right.recordedAtIso.localeCompare(left.recordedAtIso) || right.receiptId.localeCompare(left.receiptId),
    )[0];
  if (newest === undefined) {
    return { kind: "none", reasons: [] };
  }
  if (newest.verdict !== "CLEAN") {
    return { kind: "none", reasons: [`the newest review of this same description, ${newest.receiptId}, is BROKEN`] };
  }
  const reviewedEntries = readReviewedTreeDelta({ home, receipt: newest });
  if (reviewedEntries.isErr()) {
    return {
      kind: "none",
      reasons: [`the change set ${newest.receiptId} reviewed cannot be read back (${reviewedEntries.error.message})`],
    };
  }
  const decision = decideDescriptionMateriality({
    claims,
    currentEntries: current.entries,
    currentPatch: current.patch,
    reviewedEntries: reviewedEntries.value,
    reviewedPatch: newest.schemaVersion === 7 ? newest.reviewedPatch : null,
  });
  if (decision.kind === "review") {
    return { kind: "none", reasons: decision.reasons };
  }
  const receiptId = newest.receiptId;
  const notice =
    decision.basis === "identical-patch"
      ? identicalPatchCarryNotice({ movedPaths: decision.movedPaths, receiptId })
      : carriedReviewNotice({ changedPaths: decision.changedPaths, receiptId });
  return { kind: "carried", notice, receipt: newest };
}

/**
 * {@link carriedCleanReview} over the whole store, read strictly: a store holding any receipt that does not read
 * carries nothing, bar a retired file, which is passed over and named beside the decision.
 *
 * @param home the state home holding the receipts and their preparations
 * @param want the manifest the write would send, which no receipt covers exactly
 * @param current the tree delta the write would send, with its patch's evidence
 * @param claims the description's authored text
 * @returns the carried receipt with the line the write prints, or why the write needs a fresh review, with a line
 *   per retired file passed over
 */
export function carriedFromStore({
  home,
  want,
  current,
  claims,
}: {
  home: string;
  want: DescriptionReviewManifest;
  current: DescriptionPatchReading;
  claims: DescriptionClaimText;
}): StoreCarriedReview {
  return carryOverStore({
    decide: (receipts) => carriedCleanReview({ claims, current, home, receipts, want }),
    home,
  });
}
