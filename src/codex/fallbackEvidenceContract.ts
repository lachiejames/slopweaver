/**
 * The unit-ledger contract a visible-Claude fallback review carries, frozen into its request at `prepare`: the unit
 * ids its evidence must name (`./reviewEvidenceLedger.ts`), the line shape that ledger is held to, and the attempt
 * slot `prepare` claimed in the shared register (`./reviewAttemptStore.ts`), which `record` settles.
 *
 * The units and the slot are present together or not at all. A request written before the contract existed carries
 * neither and is held to the shared review shape alone, exactly as before. A contracted request written before the
 * per-check shape existed carries no `evidenceLedgerShape`: that absence is its own meaning, `unit-verdict-v1`, read
 * by an explicit branch so a request frozen then records exactly as it would have. The request is bound by digest, so
 * a contract cannot be loosened between `prepare` and `record`. Pure.
 */
import type { ReviewAttemptSlot } from "./reviewAttempts.js";
import {
  REVIEW_EVIDENCE_LEDGER_SHAPES,
  type ReviewEvidenceContract,
  type ReviewEvidenceLedgerShape,
} from "./reviewEvidenceLedger.js";

/** The contract fields of a fallback review request. */
export interface FallbackContractFields {
  /** The units the answer's evidence ledger must name, in packet order; absent on an ordinary review. */
  readonly evidenceUnitIds?: readonly string[];
  /** The attempt slot `prepare` claimed for this diff and property; present exactly when the units are. */
  readonly attemptSlot?: ReviewAttemptSlot;
  /** The ledger's line shape; written on every contracted request since the per-check shape, absent before it. */
  readonly evidenceLedgerShape?: ReviewEvidenceLedgerShape;
}

/** Whether a value is a list of non-empty strings with no repeat. */
function isUnitIdList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((id) => typeof id === "string" && id.length > 0) &&
    new Set(value).size === value.length
  );
}

/** Whether a stored value names one of the ledger shapes. A predicate, so TS1230 rules out destructuring. */
function isLedgerShape(value: unknown): value is ReviewEvidenceLedgerShape {
  return REVIEW_EVIDENCE_LEDGER_SHAPES.some((shape) => shape === value);
}

/** The one problem a malformed contract reports. */
const MALFORMED_CONTRACT =
  "evidenceUnitIds (a non-empty list of distinct unit ids) and attemptSlot (initial or incomplete-retry) are present together or not at all, and evidenceLedgerShape (unit-verdict-v1, per-check-v2, six-check-v3 or sentence-audit-v4) appears only beside them";

/**
 * Decode a request's contract fields: the units and slot together, or neither, and a line shape only beside them.
 *
 * @param value the request record
 * @returns the fields, and every reason they are malformed
 */
export function fallbackContractFields({ value }: { value: Record<string, unknown> }): {
  readonly field: FallbackContractFields;
  readonly problems: readonly string[];
} {
  const units = value["evidenceUnitIds"];
  const slot = value["attemptSlot"];
  const shape = value["evidenceLedgerShape"];
  if (units === undefined && slot === undefined && shape === undefined) {
    return { field: {}, problems: [] };
  }
  const slotOk = slot === "initial" || slot === "incomplete-retry";
  const shapeOk = shape === undefined || isLedgerShape(shape);
  if (!isUnitIdList(units) || !slotOk || !shapeOk) {
    return { field: {}, problems: [MALFORMED_CONTRACT] };
  }
  if (shape === undefined) {
    return { field: { attemptSlot: slot, evidenceUnitIds: units }, problems: [] };
  }
  return { field: { attemptSlot: slot, evidenceLedgerShape: shape, evidenceUnitIds: units }, problems: [] };
}

/**
 * The ledger contract a request holds its answer to. A contracted request with no line shape was frozen before the
 * per-check shape existed, so it is held to `unit-verdict-v1`, the only shape there was.
 *
 * @param request the request's contract fields
 * @returns the contract, or undefined for an ordinary review
 */
export function fallbackRequestContract({
  request,
}: {
  request: FallbackContractFields;
}): ReviewEvidenceContract | undefined {
  if (request.evidenceUnitIds === undefined) {
    return undefined;
  }
  const units = request.evidenceUnitIds.map((id) => ({ id }));
  if (request.evidenceLedgerShape === undefined) {
    return { kind: "unit-ledger", lineShape: "unit-verdict-v1", units };
  }
  return { kind: "unit-ledger", lineShape: request.evidenceLedgerShape, units };
}
