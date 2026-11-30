/**
 * `codex review-fallback`'s flag reads: one string flag, and `prepare`'s required set as one typed value or the
 * one failure naming every flag it requires (`./fallbackReviewRun.ts` is the verb), and the lines `prepare` prints.
 */
import { fallbackRequestContract } from "../../../codex/fallbackEvidenceContract.js";
import { type ClaudeFallbackReviewRequest, fallbackGroundLine } from "../../../codex/fallbackReview.js";
import { ledgerAuditFrame } from "../../../codex/prompt.js";
import type { ReviewEvidenceContract } from "../../../codex/reviewEvidenceLedger.js";
import type { ReviewPassId, ReviewProperty } from "../../../codex/types.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { EXIT_USAGE } from "../../exitCodes.js";
import type { ParsedFlags } from "../../parseFlags.js";
import { type CodexCommandError, CodexCommandErrors } from "./errors.js";
import { REVIEW_CONTRACT_FLAGS, type ReviewContractOptions, reviewContractOptionsOf } from "./reviewContractFlags.js";
import { refusedAsReservedWitness } from "./reviewLaneRead.js";

/**
 * A string flag's value, or `undefined` when it was not given or is blank.
 *
 * @returns the value
 */
export function stringFlag({ parsed, name }: { parsed: ParsedFlags; name: string }): string | undefined {
  const value = parsed.values[name];
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/** The review passes a fallback may stand in for. */
const REVIEW_PASSES: ReadonlySet<string> = new Set<ReviewPassId>(["r1", "r2", "r3"]);

/** Narrow a flag value to a review pass id. A predicate, so TS1230 rules out destructuring. */
function isReviewPassId(value: unknown): value is ReviewPassId {
  return typeof value === "string" && REVIEW_PASSES.has(value);
}

/** What `prepare` needs from its flags, or the reason the flags do not supply it. */
export interface PrepareArgs {
  readonly pass: ReviewPassId;
  readonly property: ReviewProperty;
  readonly base: string;
  readonly maxDiffBytes: number;
  /** The unit-ledger contract's flags, exactly as `codex review` reads them (`./reviewContractFlags.ts`). */
  readonly contract: ReviewContractOptions;
}

/**
 * Read `prepare`'s required flags, without a filesystem.
 *
 * @param parsed the parsed flag tail
 * @returns the arguments, or the one failure naming every flag `prepare` requires
 */
export function preparePrepareArgs({ parsed }: { parsed: ParsedFlags }): Result<PrepareArgs, CodexCommandError> {
  const pass = stringFlag({ name: "pass", parsed });
  const propertyId = stringFlag({ name: "property-id", parsed });
  const statement = stringFlag({ name: "property", parsed });
  const base = stringFlag({ name: "base", parsed });
  const maxDiffBytes = Number(stringFlag({ name: "max-diff-bytes", parsed }));
  const complete =
    isReviewPassId(pass) &&
    propertyId !== undefined &&
    statement !== undefined &&
    base !== undefined &&
    Number.isInteger(maxDiffBytes) &&
    maxDiffBytes > 0;
  if (!complete) {
    return err(CodexCommandErrors.prepareFlagsMissing());
  }
  const contract = reviewContractOptionsOf({ inline: true, values: stringValues({ parsed }) });
  if (contract.errors.length > 0) {
    return err(CodexCommandErrors.prepareFlagsInvalid({ reasons: contract.errors }));
  }
  return ok({ base, contract: contract.options, maxDiffBytes, pass, property: { id: propertyId, statement } });
}

/**
 * `prepare`'s flags read, or {@link EXIT_USAGE} once printed: a reserved witness property and a blank
 * `--after-refusal` are refused here, since a flag naming a ground must name one.
 *
 * @param parsed the parsed flag tail
 * @param usage the verb's usage line, printed under a missing-flag refusal
 * @returns the arguments and the refused pass `--after-refusal` names, or the exit code once printed
 */
export function prepareInputs({
  parsed,
  usage,
}: {
  parsed: ParsedFlags;
  usage: string;
}): { readonly args: PrepareArgs; readonly afterRefusal: string | undefined } | number {
  const args = preparePrepareArgs({ parsed });
  if (args.isErr()) {
    logger.error({ msg: args.error.message });
    logger.error({ msg: usage });
    return EXIT_USAGE;
  }
  if (refusedAsReservedWitness({ propertyId: args.value.property.id })) {
    return EXIT_USAGE;
  }
  const afterRefusal = stringFlag({ name: "after-refusal", parsed });
  if (parsed.values["after-refusal"] !== undefined && afterRefusal === undefined) {
    logger.error({ msg: "codex review-fallback prepare: --after-refusal needs the refused pass's artifact id" });
    return EXIT_USAGE;
  }
  return { afterRefusal, args: args.value };
}

/** The parsed flags' non-blank string values, as the contract reader takes them. */
function stringValues({ parsed }: { parsed: ParsedFlags }): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const name of REVIEW_CONTRACT_FLAGS) {
    const value = stringFlag({ name, parsed });
    if (value !== undefined) {
      values[name] = value;
    }
  }
  return values;
}

/**
 * What a ledger-contracted `prepare` adds: the ledger it owes, then the same audit frame a Codex pass reads in its
 * prompt, so a fallback session is never left to answer it as a hunt for one counterexample.
 */
function contractedLines({
  contract,
  attemptSlot,
}: {
  contract: ReviewEvidenceContract;
  attemptSlot: string;
}): readonly string[] {
  const frame = ledgerAuditFrame({ contract });
  return [
    `  evidence: a ledger naming each of the ${String(contract.units.length)} units in description/units.txt exactly once (attempt: ${attemptSlot})`,
    `  purpose: ${frame.purpose}`,
    ...frame.verdictLines.map((line) => `  ${line}`),
  ];
}

/**
 * What `prepare` prints on success. Exported so the wording a session acts on is pinned by a test.
 *
 * @param request the request just written
 * @param packetPath where the packet landed
 * @returns the lines, in order
 */
export function preparedLines({
  request,
  packetPath,
}: {
  request: ClaudeFallbackReviewRequest;
  packetPath: string;
}): readonly string[] {
  const contract = fallbackRequestContract({ request });
  return [
    `prepared fallback review ${request.requestId} (${request.pass}, ${request.property.id})`,
    `  packet: ${packetPath}`,
    `  diff: ${String(request.diffBytes)} bytes, sha256 ${request.diffSha256.slice(0, 12)}…, HEAD ${request.headSha.slice(0, 12)}`,
    `  ground: ${fallbackGroundLine({ request })}`,
    ...(contract === undefined ? [] : contractedLines({ attemptSlot: String(request.attemptSlot), contract })),
    "  Read the packet in THIS visible session, answer the one property as review-output JSON, then run",
    `  slopweaver codex review-fallback record --request ${request.requestId} --answer-file <path>`,
  ];
}
