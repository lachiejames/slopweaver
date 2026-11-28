/**
 * Effectful shell for `slopweaver github pr review-reap`: scan the home's description-review preparations and every
 * packet snapshot pool, decide the plan, print its counts, and with `--apply` carry it out.
 *
 * The decision is `../../../outbound/github/descriptionReviewReap.ts`, the scan and the removals
 * `../../../outbound/github/descriptionReviewReapStore.ts`. Without `--apply` nothing is removed and no ledger row is
 * written: the count is the whole report. With it, every unit is re-proved at its own turn, so a review that started
 * between the count and the removal keeps what it holds and is counted as moved.
 */
import { tmpdir } from "node:os";

import { logger } from "#lib/logger.js";
import { safeJsonStringify } from "#lib/safeJson.js";

import {
  type DescriptionReviewReapPlan,
  decideDescriptionReviewReap,
} from "../../../outbound/github/descriptionReviewReap.js";
import { scanDescriptionReviewReapFacts } from "../../../outbound/github/descriptionReviewReapScan.js";
import {
  applyDescriptionReviewReapPlan,
  type DescriptionReviewReapOutcome,
} from "../../../outbound/github/descriptionReviewReapStore.js";
import { stateHomePaths } from "../../../stateHome.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { parseGithubPrReviewReapArgs, visibleSessionOf } from "./prDescriptionReviewCore.js";
import { failDescriptionReviewVerb } from "./prDescriptionReviewRun.js";
import { GITHUB_PR_REVIEW_REAP_USAGE } from "./prDescriptionReviewUsage.js";

/** The edges the reap runs over, injected so a test passes plain values and no mocks. */
export interface GithubPrReviewReapDeps {
  readonly out: (args: { line: string }) => void;
  readonly writeDiagnostic: (args: { line: string }) => void;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly nowIso: () => string;
  /** The directory the snapshot pools directory sits under: the OS temp directory in production. */
  readonly poolParent: string;
}

/** The session a ledger row names: the visible session, or the plain fact that none is detected. */
function reapSession({ env }: { env: Readonly<Record<string, string | undefined>> }): string {
  const session = visibleSessionOf({ env });
  if (session === null) {
    return "description-review-reap:unnamed session";
  }
  return `description-review-reap:${session.host}:${session.id}`;
}

/** The lines a person reads: what goes, then what stays and why, then what an apply did. */
function reportLines({
  apply,
  outcome,
  plan,
}: {
  apply: boolean;
  outcome: DescriptionReviewReapOutcome | undefined;
  plan: DescriptionReviewReapPlan;
}): readonly string[] {
  const { retained } = plan;
  const verb = apply ? "planned to remove" : "would remove";
  const lines = [
    `review-reap: ${verb} ${String(plan.poolsToTake.length)} snapshot pool(s) and ` +
      `${String(plan.preparationsToTake.length)} spent preparation(s)`,
    `  kept preparations: ${String(retained.noReceipt)} with no receipt, ${String(retained.cleanPacketReceipt)} ` +
      `with a legacy CLEAN receipt, ${String(retained.unrecorded)} still being written or left aside, ` +
      `${String(retained.unreadable)} whose record no current schema reads, ` +
      `${String(retained.heldByPool)} behind a kept pool, ${String(retained.heldByTree)} with a tree registered elsewhere`,
    `  kept pools: ${String(retained.liveOrUnknownPool)} held or unreadable, ${String(retained.unprovenPool)} ` +
      `whose repository is not proven the packet, ${String(retained.ineligiblePool)} not this home's packet pools`,
  ];
  if (outcome === undefined) {
    return [...lines, "  nothing was removed: re-run with --apply"];
  }
  return [
    ...lines,
    `  removed ${String(outcome.poolsRemoved)} pool(s) and ${String(outcome.preparationsRemoved)} preparation(s), ` +
      `freeing ${(outcome.freedBytes / (1024 * 1024)).toFixed(1)} MiB; ${String(outcome.movedSinceReport)} ` +
      "moved since the count and were kept",
    ...outcome.movedReasons.map((moved) => `  KEPT ${moved.code}: ${moved.message}`),
    ...outcome.failures.map((failure) => `  FAILED ${failure.code}: ${failure.message}`),
  ];
}

/**
 * Run `github pr review-reap`.
 *
 * @param deps the injected edges
 * @param rest argv after `github pr review-reap`
 * @returns the process exit code: 0 when the count printed, or every planned removal either happened or was kept
 *   because it moved; 1 when the scan or the plan was refused, or any removal failed
 */
export function runGithubPrReviewReap({
  deps,
  rest,
}: {
  deps: GithubPrReviewReapDeps;
  rest: readonly string[];
}): number {
  const parsed = parseGithubPrReviewReapArgs({ rest });
  if (parsed.isErr()) {
    return failDescriptionReviewVerb({ deps, error: parsed.error, usage: GITHUB_PR_REVIEW_REAP_USAGE });
  }
  const { apply, home: named, json } = parsed.value;
  const home = resolveHome({ named });
  const scan = scanDescriptionReviewReapFacts({ home, poolParent: deps.poolParent });
  if (scan.isErr()) {
    deps.writeDiagnostic({ line: scan.error.message });
    return EXIT_ERROR;
  }
  const plan = decideDescriptionReviewReap({ facts: scan.value.facts });
  if (plan.isErr()) {
    deps.writeDiagnostic({ line: plan.error.message });
    return EXIT_ERROR;
  }
  const outcome = apply
    ? applyDescriptionReviewReapPlan({
        home,
        ledgerPath: stateHomePaths({ home }).homeReclaimLedgerJsonl,
        nowIso: deps.nowIso,
        plan: plan.value,
        poolParent: deps.poolParent,
        preparationsRoot: scan.value.preparationsRoot,
        session: reapSession({ env: deps.env }),
      })
    : undefined;
  if (json) {
    deps.out({
      line: safeJsonStringify({ label: "a review-reap report", value: { apply, outcome, plan: plan.value } }),
    });
  } else {
    for (const line of reportLines({ apply, outcome, plan: plan.value })) {
      deps.out({ line });
    }
  }
  return outcome === undefined || outcome.failures.length === 0 ? EXIT_OK : EXIT_ERROR;
}

/**
 * Production edges: the real environment, clock and output channels, and the OS temp directory the pools live under.
 *
 * @returns the deps
 */
export function productionGithubPrReviewReapDeps(): GithubPrReviewReapDeps {
  return {
    env: process.env,
    nowIso: () => new Date().toISOString(),
    out: logger.out,
    poolParent: tmpdir(),
    writeDiagnostic: ({ line }) => {
      logger.error({ msg: line });
    },
  };
}
