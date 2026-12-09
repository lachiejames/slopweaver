/**
 * The production wiring of `github merge --admin`'s edges — the composition root, kept apart from
 * `./mergeAdminRun.ts` so the merge's order of operations reads without it. The shape lives in
 * `./mergeAdminTypes.ts`.
 */

import { doorLedgerPort } from "../../../admit/doorLedgerPort.js";
import { productionBaselineBumpWitnessReader } from "../../../codex/baselineBumpWitnessRun.js";
import { productionLocalCodexLoopReader } from "../../../codex/landingGateRun.js";
import { githubToken } from "../../../config.js";
import { logger } from "../../../lib/logger.js";
import { trackEffect } from "../../../lib/pendingEffects.js";
import { readOrganisation } from "../../../organisation/read.js";
import { makeGithubAdminMergeApi } from "../../../outbound/github/adminMerge.js";
import { sweepMergePrivateTerms } from "../../../outbound/github/privateTermsSweep.js";
import { githubWritePrivacy } from "../../../outbound/github/writePrivacy.js";
import { measureRequiredBaseFreshness, productionBaseFreshnessRunDeps } from "./baseFreshnessRun.js";
import { resolveCommitSha } from "./gitAncestry.js";
import { productionMergeHoldDeps, publishHoldEvent } from "./holdDeps.js";
import { productionProbePostMergeDocsBudget } from "./mergeAdminProbe.js";
import type { GithubAdminMergeDeps } from "./mergeAdminTypes.js";
import { productionGithubPushDeps } from "./pushRun.js";
import { releaseHeldPullRequest } from "./releaseRun.js";
import { productionWalkthroughStepDeps } from "./walkthroughStepDeps.js";

/**
 * The production edges.
 *
 * @returns the real credential, GitHub write client, Git measurement and output sink
 */
export function productionGithubAdminMergeDeps(): GithubAdminMergeDeps {
  const holdDeps = productionMergeHoldDeps();
  return {
    doorLedger: doorLedgerPort(),
    landingProof: { readOrganisation: ({ home }) => readOrganisation({ home }) },
    localSha: ({ cwd, ref }) => resolveCommitSha({ cwd, ref }),
    makeApi: ({ home, token }) => makeGithubAdminMergeApi({ privacy: githubWritePrivacy({ home }), token }),
    measureBaseFreshness: ({ cwd, remote, baseBranch, headSha }) =>
      measureRequiredBaseFreshness({
        cwd,
        defaultBranch: baseBranch,
        deps: productionBaseFreshnessRunDeps({ git: productionGithubPushDeps() }),
        headSha,
        remote,
      }),
    nowIso: () => new Date().toISOString(),
    out: ({ line }) => {
      logger.out({ line });
    },
    probePostMergeDocsBudget: productionProbePostMergeDocsBudget,
    readBumpWitness: productionBaselineBumpWitnessReader(),
    readCodexLoop: productionLocalCodexLoopReader(),
    // Both run against the store now, so each is asynchronous behind its synchronous edge: tracked, so the process
    // shell waits for it before exiting (`lib/pendingEffects.ts`), and narrated, never thrown, on failure.
    publishAlert: ({ event, home }) => {
      trackEffect({ effect: publishHoldEvent({ deps: holdDeps, event, home }) });
    },
    releaseOwnHold: ({ home, pr, repo, sha }) => {
      trackEffect({ effect: releaseHeldPullRequest({ deps: holdDeps, home, pr, repo, sha }) });
    },
    sweepPrivateTerms: ({ repoRoot, base, headSha, home }) =>
      sweepMergePrivateTerms({ base, headRef: headSha, home, repo: repoRoot }),
    token: ({ home }) => githubToken({ home }),
    walkthrough: productionWalkthroughStepDeps(),
  };
}
