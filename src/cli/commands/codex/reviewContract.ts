/**
 * The unit-ledger contract on `codex review` and `codex review-fallback prepare`: read the units file a property's
 * evidence must account for, refuse the ledger property without one, and hold the pass to the shared two-attempt
 * register (`../../../codex/reviewAttemptStorePort.ts`, its rows in the store).
 *
 * The description review's property is the one that owes a ledger today, so a review answering it with no units file
 * is refused before any spend: its answer would be accepted here as a verdict and then refused at `review-record`,
 * with the duplicate gate already closed against a retry.
 */
import { readFileSync } from "node:fs";

import { errorMessage } from "#lib/errorMessage.js";
import { logger } from "#lib/logger.js";
import { err, ok, type Result } from "#lib/result.js";

import type { FallbackContractFields } from "../../../codex/fallbackEvidenceContract.js";
import type { HeldReviewAttempt, ReviewAttemptPort } from "../../../codex/reviewAttemptStorePort.js";
import { attemptOutcomeOf } from "../../../codex/reviewAttempts.js";
import type { ReviewEvidenceContract, ReviewEvidenceLedgerShape } from "../../../codex/reviewEvidenceLedger.js";
import {
  DESCRIPTION_REVIEW_PROPERTY,
  EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY,
  OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY,
  SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY,
  SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY,
  UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY,
} from "../../../outbound/github/descriptionReviewTypes.js";
import { parseDescriptionReviewUnits } from "../../../outbound/github/descriptionReviewUnits.js";
import { EXIT_ERROR } from "../../exitCodes.js";
import { type CodexCommandError, CodexCommandErrors, codexCommandErrorLines } from "./errors.js";
import type { PrepareArgs } from "./fallbackPrepareArgs.js";
import type { PassInvocation } from "./passRoute.js";
import type { ReviewContractOptions } from "./reviewContractFlags.js";

/**
 * The line shape a ledger review's property asks for. The schema-5 description property was asked with one verdict
 * per unit, so a review a session runs over a packet prepared then is held to exactly that; the schema-10 property asks
 * six checks of each unit and the per-sentence rulings of each listed sentence; the schema-8 and schema-9
 * properties ask six checks of each unit; every other ledger review, the schema-6 and schema-7 description properties
 * included, answers five checks of each unit.
 *
 * @param statement the one property statement the review answers
 * @returns the shape its ledger is held to
 */
function ledgerShapeFor({ statement }: { statement: string }): ReviewEvidenceLedgerShape {
  if (statement === UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY) {
    return "unit-verdict-v1";
  }
  if (statement === SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY) {
    return "sentence-audit-v4";
  }
  if (
    statement === EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY ||
    statement === SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY
  ) {
    return "six-check-v3";
  }
  return "per-check-v2";
}

/**
 * The contract a review runs under: the units its ledger names and the line shape it is held to when a units file
 * was given, and none otherwise. Every ledger-owing description property runs alone and with its units file, so no
 * fan-out and no bare property can answer it outside the two-attempt register.
 *
 * @param statements every property statement the review answers
 * @param evidenceUnitsFile the `--evidence-units-file` path, when given
 * @returns the contract, undefined for an ordinary review, or every reason it is refused
 */
export function readEvidenceContract({
  statements,
  evidenceUnitsFile,
}: {
  statements: readonly string[];
  evidenceUnitsFile: string | undefined;
}): Result<ReviewEvidenceContract | undefined, CodexCommandError> {
  const owesLedger = [
    SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY,
    EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY,
    SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY,
    OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY,
    DESCRIPTION_REVIEW_PROPERTY,
    UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY,
  ].some((property) => statements.includes(property));
  if (owesLedger && (evidenceUnitsFile === undefined || statements.length !== 1)) {
    return err(CodexCommandErrors.ledgerUncontracted());
  }
  if (evidenceUnitsFile === undefined) {
    return ok(undefined);
  }
  const statement = statements[0];
  if (statements.length !== 1 || statement === undefined) {
    return err(CodexCommandErrors.ledgerUnitsBesideOthers());
  }
  const lineShape = ledgerShapeFor({ statement });
  let text: string;
  try {
    text = readFileSync(evidenceUnitsFile, "utf8");
  } catch (error: unknown) {
    return err(CodexCommandErrors.evidenceUnitsUnreadable({ path: evidenceUnitsFile, why: errorMessage({ error }) }));
  }
  return parseDescriptionReviewUnits({ text })
    .mapErr((reasons) => CodexCommandErrors.evidenceUnitsInvalid({ reasons }))
    .map((units): ReviewEvidenceContract => ({
      kind: "unit-ledger",
      lineShape,
      units: units.map((unit) => ({ id: unit.id })),
    }));
}

/** A review's ledger contract and the attempt it holds: both undefined for an ordinary review. */
export interface LedgerAttempt {
  readonly contract: ReviewEvidenceContract | undefined;
  readonly held: HeldReviewAttempt | undefined;
}

/**
 * Read this review's ledger contract and, when it has one, claim its attempt; or print why it may not run. Asked
 * after every other refusal before spend, so a review refused for another reason never holds a slot.
 *
 * @param properties every property the review answers; a contract holds exactly one
 * @param flags the contract's two flags
 * @param diffSha256 the captured diff's digest, which with the property id keys the attempt
 * @param attemptPort the two-attempt register
 * @param home the Slopweaver home whose store holds the attempts
 * @param reviewer who takes the attempt
 * @param nowIso when the claim is taken
 * @returns the contract and held slot, or {@link EXIT_ERROR} once the refusal is printed
 */
export async function ledgerAttemptOrExit({
  attemptPort,
  properties,
  flags,
  diffSha256,
  home,
  reviewer,
  nowIso,
}: {
  attemptPort: ReviewAttemptPort;
  properties: readonly { readonly id: string; readonly statement: string }[];
  flags: ReviewContractOptions;
  diffSha256: string;
  home: string;
  reviewer: "codex" | "claude-fallback";
  nowIso: string;
}): Promise<LedgerAttempt | number> {
  const contract = readEvidenceContract({
    evidenceUnitsFile: flags.evidenceUnitsFile,
    statements: properties.map((property) => property.statement),
  });
  if (contract.isErr()) {
    for (const msg of codexCommandErrorLines({ error: contract.error })) {
      logger.error({ msg: `refused before any spend: ${msg}` });
    }
    return EXIT_ERROR;
  }
  const property = properties[0];
  if (contract.value === undefined || property === undefined) {
    return { contract: undefined, held: undefined };
  }
  const held = await attemptPort.claim({
    home,
    key: { diffSha256, propertyId: property.id },
    nowIso,
    requestedRetryOf: flags.retryAfterIncomplete,
    reviewer,
  });
  if (held.isErr()) {
    logger.error({ msg: `refused before any spend: ${held.error.message}` });
    return EXIT_ERROR;
  }
  return { contract: contract.value, held: held.value };
}

/**
 * Claim the attempt a ledger-contracted `codex review-fallback prepare` holds, after its every other refusal.
 *
 * @param args the read flags, whose property and contract key the claim
 * @param attemptPort the two-attempt register
 * @param diffSha256 the captured diff's digest
 * @param home the Slopweaver home whose store holds the attempts
 * @param nowIso when the claim is taken
 * @returns the contract and held slot, or the exit code once the refusal is printed
 */
export async function claimFallbackAttempt({
  args,
  attemptPort,
  diffSha256,
  home,
  nowIso,
}: {
  args: PrepareArgs;
  attemptPort: ReviewAttemptPort;
  diffSha256: string;
  home: string;
  nowIso: string;
}): Promise<LedgerAttempt | number> {
  return ledgerAttemptOrExit({
    attemptPort,
    diffSha256,
    flags: args.contract,
    home,
    nowIso,
    properties: [args.property],
    reviewer: "claude-fallback",
  });
}

/**
 * The contract a fallback request freezes: its unit ids and the slot `prepare` claimed, or nothing for an ordinary
 * review.
 *
 * @param ledger what {@link ledgerAttemptOrExit} answered
 * @returns the request's contract fields
 */
export function fallbackLedgerFields({ ledger }: { ledger: LedgerAttempt }): FallbackContractFields {
  if (ledger.contract === undefined || ledger.held === undefined) {
    return {};
  }
  return {
    attemptSlot: ledger.held.slot,
    evidenceLedgerShape: ledger.contract.lineShape,
    evidenceUnitIds: ledger.contract.units.map((unit) => unit.id),
  };
}

/**
 * Settle a Codex review's held attempt from the one pass it ran: its verdict, its INCOMPLETE, or a release when it
 * produced neither or never ran.
 *
 * @param held the slot the review holds, or undefined for an ordinary review
 * @param passes what the fan-out produced; a contracted review has exactly one property
 * @param nowIso when it settled
 */
export async function settleHeldAttempt({
  held,
  passes,
  nowIso,
}: {
  held: HeldReviewAttempt | undefined;
  passes: readonly PassInvocation[];
  nowIso: string;
}): Promise<void> {
  if (held === undefined) {
    return;
  }
  const only = passes[0];
  const settled =
    passes.length !== 1 || only?.kind !== "completed"
      ? await held.settle({ atIso: nowIso, attemptId: "", outcome: "release" })
      : await held.settle({
          atIso: nowIso,
          attemptId: only.pass.record.artifactId,
          outcome: attemptOutcomeOf({ outcome: only.pass.record.outcome }),
        });
  if (settled.isErr()) {
    // A fact beside the verdict, never inside it: an unsettled Codex claim reads as abandoned once this process exits.
    logger.error({ msg: `codex review: the attempt slot was not settled: ${settled.error.message}` });
  }
}
