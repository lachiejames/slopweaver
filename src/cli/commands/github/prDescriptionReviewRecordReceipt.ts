/**
 * The receipt `github pr review-record` stores once a review is bound to its packet, and what follows storing it.
 *
 * A schema-11 packet's review becomes a schema-8 unit-ledger receipt carrying each eligible check from the newest receipt
 * on the same head branch under the same review rules (`../../../outbound/github/descriptionReviewUnitCarry.ts`) and
 * binding the patch its reviewer read, so a later carry survives a rebase that moved only the base under that edit, and
 * that branch. A schema-8 to schema-10 packet, prepared before packets recorded their branch, becomes a schema-7 receipt
 * with nothing carried; an earlier packet's review stays the self-contained receipt it always was. Once stored, the packet's preparation is released, since the receipt now
 * carries the delta its reviewer read. The shell that resolves and binds the review is `./prDescriptionReviewRun.ts`.
 */
import { ok, type Result } from "#lib/result.js";
import type { DescriptionPatchEvidence } from "../../../outbound/github/descriptionPatchEvidence.js";
import { type BoundDescriptionReview, descriptionReceiptOf } from "../../../outbound/github/descriptionReview.js";
import { SIX_CHECK_CARRY_DEPENDENCIES } from "../../../outbound/github/descriptionReviewCarryDependencies.js";
import { readPacketTreeDelta } from "../../../outbound/github/descriptionReviewDelta.js";
import type { DescriptionReviewError } from "../../../outbound/github/descriptionReviewErrors.js";
import { readUnitLedgerReceipts } from "../../../outbound/github/descriptionReviewReceiptListing.js";
import {
  type PacketLedger,
  readReviewedComments,
  readReviewedPatchEvidence,
  requirePacketLedger,
} from "../../../outbound/github/descriptionReviewRecordChecks.js";
import type {
  DescriptionReviewPreparation,
  DescriptionReviewReceipt,
  ReviewableDescriptionPreparation,
  SelfContainedReceipt,
  StoredDescriptionReviewPreparation,
} from "../../../outbound/github/descriptionReviewTypes.js";
import {
  decideUnitCarry,
  type UnitCarryDecision,
  unitCarryNoticeLines,
} from "../../../outbound/github/descriptionReviewUnitCarry.js";
import {
  branchlessUnitLedgerReceiptOf,
  unitLedgerReceiptOf,
  unitLedgerSourcesOf,
} from "../../../outbound/github/descriptionReviewUnitCarryReceipts.js";
import type { SupervisorSession } from "../../../supervisor/session.js";
import type { GithubPrDescriptionReviewDeps } from "./prDescriptionReviewRun.js";

/** A receipt about to be stored, and the lines `review-record` prints about its carry. */
export interface RecordedReview {
  readonly receipt: DescriptionReviewReceipt;
  /** One line per carried unit, printed under the verdict. */
  readonly carryLines: readonly string[];
  /** Why no carry was attempted, printed on the diagnostic channel; null when the store read. */
  readonly carryRefusal: string | null;
}

/**
 * The unit-ledger receipt a schema-11 packet's review becomes, carrying each eligible check from the newest receipt on
 * the same head branch under the same review rules, and binding the patch its reviewer read and that branch. A stored
 * file whose `schemaVersion` is an integer below 6 is skipped, since it holds no unit ledger; any other file that does
 * not read carries nothing, so the fresh verdict stands.
 */
function receiptWithCarry({
  home,
  ledger,
  preparation,
  receipt,
  reviewedPatch,
}: {
  home: string;
  ledger: Extract<PacketLedger, { kind: "six-check" }>;
  preparation: DescriptionReviewPreparation;
  receipt: SelfContainedReceipt;
  reviewedPatch: DescriptionPatchEvidence;
}): RecordedReview {
  const stored = readUnitLedgerReceipts({ home });
  const sources = stored.isOk() ? unitLedgerSourcesOf({ receipts: stored.value }) : [];
  const decision = decideUnitCarry({
    context: {
      change: { entries: receipt.reviewedTreeDelta, patch: reviewedPatch },
      existingComments: receipt.reviewedExistingComments,
      headBranch: preparation.headBranch,
      manifest: preparation.manifest,
      packetReadmeSha256: ledger.packetReadmeSha256,
      preparationSchemaVersion: ledger.preparationSchemaVersion,
    },
    freshUnits: ledger.freshUnits,
    sources,
    dependencies: SIX_CHECK_CARRY_DEPENDENCIES,
  });
  return {
    carryLines: unitCarryNoticeLines({ carried: decision.carried }),
    carryRefusal: stored.isOk()
      ? null
      : `review-record: no unit verdict was carried, because a stored receipt does not read: ${stored.error.message}`,
    receipt: unitLedgerReceiptOf({
      decision,
      headBranch: preparation.headBranch,
      packetReadmeSha256: ledger.packetReadmeSha256,
      receipt,
      reviewedPatch,
    }),
  };
}

/**
 * The unit-ledger receipt a schema-8, schema-9 or schema-10 packet's review becomes: its fresh ledger and verdict, with
 * nothing carried, because its packet recorded no head branch for a source to share.
 */
function receiptWithoutCarry({
  ledger,
  preparationSchemaVersion,
  receipt,
  reviewedPatch,
}: {
  ledger: Extract<PacketLedger, { kind: "six-check" }>;
  preparationSchemaVersion: 8 | 9 | 10;
  receipt: SelfContainedReceipt;
  reviewedPatch: DescriptionPatchEvidence;
}): RecordedReview {
  const units = ledger.freshUnits.map((unit) => ({ checks: unit.checks, id: unit.id, text: unit.text }));
  const decision: UnitCarryDecision = {
    carried: [],
    sourceReceiptId: null,
    units,
    verdict: units.some((unit) => unit.checks.includes("broken")) ? "BROKEN" : "CLEAN",
  };
  return {
    carryLines: [],
    carryRefusal: `review-record: no unit verdict was carried, because packet schema ${String(preparationSchemaVersion)} records no head branch; prepare it again to carry`,
    receipt: branchlessUnitLedgerReceiptOf({
      decision,
      packetReadmeSha256: ledger.packetReadmeSha256,
      preparationSchemaVersion,
      receipt,
      reviewedPatch,
    }),
  };
}

/** The receipt a six-check packet's review becomes once the patch its reviewer read is bound, by its packet schema. */
function sixCheckReceipt({
  home,
  ledger,
  preparation,
  receipt,
  reviewedPatch,
}: {
  home: string;
  ledger: Extract<PacketLedger, { kind: "six-check" }>;
  preparation: ReviewableDescriptionPreparation;
  receipt: SelfContainedReceipt;
  reviewedPatch: DescriptionPatchEvidence;
}): RecordedReview {
  const schema = preparation.schemaVersion;
  if (schema === 11) {
    return receiptWithCarry({ home, ledger, preparation, receipt, reviewedPatch });
  }
  if (schema === 8 || schema === 9 || schema === 10) {
    return receiptWithoutCarry({ ledger, preparationSchemaVersion: schema, receipt, reviewedPatch });
  }
  // `requirePacketLedger` reads a six-check ledger for a schema 8 to 11 packet alone, so an earlier one stays the
  // self-contained receipt it always was, exactly as a ledger of kind "none" does.
  return { carryLines: [], carryRefusal: null, receipt };
}

/**
 * The receipt a review becomes once its packet's ledger is known: an earlier packet's self-contained receipt as
 * before, or for a schema-8 packet a unit-ledger receipt once the patch its reviewer read is bound.
 */
function receiptForLedger({
  home,
  ledger,
  preparation,
  receipt,
  repoRoot,
}: {
  home: string;
  ledger: PacketLedger;
  preparation: ReviewableDescriptionPreparation;
  receipt: SelfContainedReceipt;
  repoRoot: string;
}): Result<RecordedReview, DescriptionReviewError> {
  if (ledger.kind === "none") {
    return ok({ carryLines: [], carryRefusal: null, receipt });
  }
  return readReviewedPatchEvidence({ preparation, repoRoot, reviewedTreeDelta: receipt.reviewedTreeDelta }).map(
    (reviewedPatch) => sixCheckReceipt({ home, ledger, preparation, receipt, reviewedPatch }),
  );
}

/**
 * The receipt a bound, fresh review becomes: its ledger held to the packet's units, the change set and existing
 * comments it read checked against the manifest, and any eligible check carried.
 *
 * @param bound the review bound to its packet's own preparation
 * @param packet the preparation as stored, whose delta the receipt keeps
 * @param recordedBy the visible session recording the review, or null when none is detected
 * @param repoRoot the packet repository the review read
 * @returns the receipt and its carry lines, or why the review is not one of this packet
 */
export function recordedReviewOf({
  bound,
  deps,
  home,
  packet,
  recordedBy,
  repoRoot,
}: {
  bound: BoundDescriptionReview;
  deps: Pick<GithubPrDescriptionReviewDeps, "newId" | "nowIso">;
  home: string;
  packet: StoredDescriptionReviewPreparation;
  recordedBy: SupervisorSession | null;
  repoRoot: string;
}): Result<RecordedReview, DescriptionReviewError> {
  const { candidate, preparation } = bound;
  return requirePacketLedger({ candidate, preparation, repoRoot }).andThen((ledger) =>
    readPacketTreeDelta({ preparation: packet, repoRoot }).andThen((reviewedTreeDelta) =>
      readReviewedComments({ preparation, repoRoot }).andThen((reviewedExistingComments) =>
        receiptForLedger({
          home,
          ledger,
          preparation,
          receipt: descriptionReceiptOf({
            candidate,
            preparation,
            receiptId: deps.newId(),
            recordedAtIso: deps.nowIso(),
            recordedBy,
            reviewedExistingComments,
            reviewedTreeDelta,
          }),
          repoRoot,
        }),
      ),
    ),
  );
}

/**
 * Release the preparation a just-stored receipt names, with its packet's snapshot pool: the receipt now carries the
 * delta its reviewer read, so nothing later needs the packet. A release that removes nothing says why on the
 * diagnostic channel and leaves the exit code to the verdict; `github pr review-reap` takes what it kept.
 */
export function releasePacket({
  deps,
  home,
  preparationId,
}: {
  deps: Pick<GithubPrDescriptionReviewDeps, "releasePreparation" | "writeDiagnostic">;
  home: string;
  preparationId: string;
}): void {
  const released = deps.releasePreparation({ home, preparationId, session: `description-review:${preparationId}` });
  const kept = `review-record: the receipt is stored, but preparation ${preparationId} was kept`;
  if (released.isErr()) {
    deps.writeDiagnostic({ line: `${kept}: ${released.error.message}` });
    return;
  }
  const { failures, movedReasons, preparationsRemoved } = released.value;
  // Every step's failure is printed, a pool's included when the preparation itself went, as `review-reap --apply`
  // prints them; the exit code stays the verdict's.
  for (const note of [...movedReasons, ...failures]) {
    deps.writeDiagnostic({ line: `review-record: the receipt is stored; ${note.code}: ${note.message}` });
  }
  if (preparationsRemoved === 1) {
    return;
  }
  const held = "a live review holds its snapshot pool, a tree is registered against its packet, or its record moved";
  const why = movedReasons.length + failures.length === 0 ? held : "as the line(s) above say";
  deps.writeDiagnostic({ line: `${kept}: ${why}; \`github pr review-reap\` removes it once that clears` });
}
