/**
 * The unit-ledger contract a visible-Claude fallback review carries, frozen into its request at `prepare`: the unit
 * ids its evidence must name (`./reviewEvidenceLedger.ts`) and the attempt slot `prepare` claimed in the shared
 * register (`./reviewAttemptStore.ts`), which `record` settles.
 *
 * Both fields are present together or not at all. A request written before the contract existed carries neither and
 * is held to the shared review shape alone, exactly as before. The request is bound by digest, so a contract cannot
 * be loosened between `prepare` and `record`. Pure.
 */
import type { ReviewAttemptSlot } from "./reviewAttempts.js";
import type { ReviewEvidenceContract } from "./reviewEvidenceLedger.js";

/** The contract fields of a fallback review request. */
export interface FallbackContractFields {
  /** The units the answer's evidence ledger must name, in packet order; absent on an ordinary review. */
  readonly evidenceUnitIds?: readonly string[];
  /** The attempt slot `prepare` claimed for this diff and property; present exactly when the units are. */
  readonly attemptSlot?: ReviewAttemptSlot;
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

/**
 * Decode a request's contract fields: both, or neither.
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
  if (units === undefined && slot === undefined) {
    return { field: {}, problems: [] };
  }
  const slotOk = slot === "initial" || slot === "incomplete-retry";
  if (!isUnitIdList(units) || !slotOk) {
    return {
      field: {},
      problems: [
        "evidenceUnitIds (a non-empty list of distinct unit ids) and attemptSlot (initial or incomplete-retry) are present together or not at all",
      ],
    };
  }
  return { field: { attemptSlot: slot, evidenceUnitIds: units }, problems: [] };
}

/**
 * The ledger contract a request holds its answer to.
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
  return { kind: "unit-ledger", units: request.evidenceUnitIds.map((id) => ({ id })) };
}
