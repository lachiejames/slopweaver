/**
 * The spending half of `codex review`, once every refusal before spend has passed: claim the ledger attempt a
 * contracted property holds, fan the properties out one bounded call each, and settle the attempt from what ran
 * (`./run.ts` is the shell that reaches here; `./reviewContract.ts` owns the attempt).
 *
 * Each property is its OWN bounded call against the BYTE-IDENTICAL diff, so the verdicts are comparable and one
 * property failing cannot erase a sibling's artifact — and each is admitted, then routed, when its own slot opens, so
 * no property spends on a fleet reading taken before it started.
 */
import { type LockedCodexClient } from "../../../codex/client.js";
import { reviewPassKey } from "../../../codex/duplicate.js";
import type { ReviewDiff } from "../../../codex/gitDiff.js";
import { type CompletedPass, runReviewProperty } from "../../../codex/orchestrate.js";
import type { AdmittedPass } from "../../../codex/passAdmission.js";
import { codexPassRuntimePaths } from "../../../codex/passRuntimePaths.js";
import type { PassProfile } from "../../../codex/profiles.js";
import type { ReviewEvidenceContract } from "../../../codex/reviewEvidenceLedger.js";
import type { CodexPassTree, PassBound, ReviewProperty } from "../../../codex/types.js";
import { logger } from "../../../lib/logger.js";
import { stateHomePaths } from "../../../stateHome.js";
import { EXIT_ERROR } from "../../exitCodes.js";
import { admitFor } from "./admitFor.js";
import type { CodexReviewOptions } from "./core.js";
import { type CodexDeps, watchFor } from "./passDeps.js";
import { fanOutAdmittedReview } from "./passRoute.js";
import { ledgerAttemptOrExit, settleHeldAttempt } from "./reviewContract.js";

/** The diff a review will judge, and the tree it came from — one reading for the whole fan-out. */
export interface ScopedDiff {
  readonly diff: ReviewDiff;
  /** `undefined` when the checkout moved while the diff was being read, so no single tree describes it. */
  readonly tree: CodexPassTree | undefined;
}

/** What one review shares with every property it fans out. */
interface FanOutInputs {
  readonly bound: PassBound;
  readonly deps: CodexDeps;
  readonly home: string;
  readonly options: CodexReviewOptions;
  readonly profile: PassProfile & { readonly mode: "review" };
  readonly properties: readonly ReviewProperty[];
  readonly scoped: ScopedDiff;
}

/** Every pass the fan-out ran, in property order. */
type FannedOut = Awaited<ReturnType<typeof fanOutAdmittedReview>>;

/** One admitted, routed property's own bounded review call, against the diff the fan-out froze before it started. */
async function runOneProperty({
  admitted,
  client,
  contract,
  property,
  scratchRoot,
  inputs: { bound, deps, home, options, profile, scoped },
}: {
  admitted: AdmittedPass;
  client: LockedCodexClient;
  contract: ReviewEvidenceContract | undefined;
  property: ReviewProperty;
  scratchRoot: string;
  inputs: FanOutInputs;
}): Promise<CompletedPass> {
  return runReviewProperty({
    admitted,
    baseRef: options.base,
    bound,
    client,
    contract,
    diff: scoped.diff,
    diffTree: scoped.tree,
    orchestrationRoot: stateHomePaths({ home }).orchestration,
    profile,
    property,
    runtime: deps.runtime,
    scratchRoot,
    ...(deps.newId !== undefined ? { newId: deps.newId } : {}),
    ...watchFor({ boundMs: bound.totalMs, deps, pass: options.pass }),
  });
}

/**
 * Claim the contracted property's attempt, run every property, and settle the attempt; or refuse before any spend
 * when the ledger contract does not fit or its attempt is not admitted.
 *
 * @param inputs what every property of this review shares
 * @returns every pass the fan-out ran, or the exit code once a refusal is printed
 */
export async function ledgeredReviewFanOut({ inputs }: { inputs: FanOutInputs }): Promise<FannedOut | number> {
  const { bound, deps, home, options, profile, properties, scoped } = inputs;
  const orchestrationRoot = stateHomePaths({ home }).orchestration;
  // Resolved before the attempt is claimed, so a runtime directory that cannot be trusted stops the review before
  // any claim or spend.
  const runtimePaths = codexPassRuntimePaths({ home });
  if (runtimePaths.isErr()) {
    logger.error({ msg: `codex review: no scratch for the passes: ${runtimePaths.error.message}` });
    return EXIT_ERROR;
  }
  const { scratchRoot } = runtimePaths.value;
  const ledger = ledgerAttemptOrExit({
    diffSha256: scoped.diff.sha256,
    flags: options,
    nowIso: deps.runtime.nowIso(),
    orchestrationRoot,
    properties,
    reviewer: "codex",
  });
  if (typeof ledger === "number") {
    return ledger;
  }
  const passes = await fanOutAdmittedReview({
    // A constant key: the diff was frozen before the fan-out started, so this key cannot go stale.
    admitOf: ({ property }) =>
      admitFor({
        keyAt: () => reviewPassKey({ diffSha256: scoped.diff.sha256, pass: profile.id, propertyId: property.id }),
        orchestrationRoot,
        repoRoot: scoped.diff.repoRoot,
      }),
    concurrency: options.concurrency,
    properties,
    route: { bound, deps, home, model: options.model },
    run: ({ admitted, client, property }) =>
      runOneProperty({ admitted, client, contract: ledger.contract, inputs, property, scratchRoot }),
  });
  settleHeldAttempt({ held: ledger.held, nowIso: deps.runtime.nowIso(), passes });
  return passes;
}
