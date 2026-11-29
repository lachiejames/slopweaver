/**
 * Effectful shell for `slopweaver github pr review-status`: does a pull request's description review receipt still
 * carry, after a rebase or a rule change, without writing anything?
 *
 * It reads the pull request ONCE (`../../../outbound/github/descriptionReviewLiveRead.ts`), recovers its form from
 * the live body only to find the screenshots it shows, builds the exact description a write posting no inline
 * comments would send at the head GitHub reports (or `--head`), and asks the gate's own assessment
 * (`assessDescriptionReview`). Unlike the write verbs' check, a miss leaves no pending packet behind: this verb writes
 * no file, no door record and nothing to GitHub.
 *
 * Dispatched by `./run.ts` before `parseGithubPrArgs`, beside the other description review subverbs.
 */
import { logger } from "#lib/logger.js";
import { safeJsonStringify } from "#lib/safeJson.js";

import {
  assessDescriptionReview,
  type DescriptionUnderReview,
} from "../../../outbound/github/descriptionReviewGate.js";
import {
  type LiveDescription,
  type LiveDescriptionReader,
  readLiveDescription,
} from "../../../outbound/github/descriptionReviewLiveRead.js";
import { installedRulesRoot } from "../../../outbound/github/descriptionReviewRules.js";
import { recoverPrForm } from "../../../outbound/github/recovery.js";
import { EXIT_ERROR } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { descriptionImagesOf } from "./descriptionReviewCheck.js";
import { failDescriptionReviewVerb } from "./prDescriptionReviewRun.js";
import {
  descriptionReviewStatusReport,
  exitCodeForDescriptionReviewStatus,
  type GithubPrReviewStatusArgs,
  parseGithubPrReviewStatusArgs,
  renderDescriptionReviewStatusText,
} from "./prDescriptionReviewStatusCore.js";
import { GITHUB_PR_REVIEW_STATUS_USAGE } from "./prDescriptionReviewUsage.js";

/** The edges `review-status` runs over, injected so a test passes plain values and no mocks. */
export interface GithubPrReviewStatusDeps {
  readonly out: (args: { line: string }) => void;
  readonly writeDiagnostic: (args: { line: string }) => void;
  /** The working directory a `--cwd`-less status reads the change set from. */
  readonly cwd: string;
  /** The running CLI's tree, the written rules' source for any repository but this source repository. */
  readonly installedRulesRoot: string;
  /** The one live read of the pull request. */
  readonly readLive: LiveDescriptionReader;
}

/** The screenshots the live body shows, each matched to its upload receipt, or the lines saying which cannot be. */
function liveImages({
  args,
  home,
  live,
}: {
  args: GithubPrReviewStatusArgs;
  home: string;
  live: LiveDescription;
}): ReturnType<typeof descriptionImagesOf> {
  const recovered = recoverPrForm({
    live: {
      draft: live.draft,
      target: { base: live.baseBranch, head: live.headBranch, owner: args.owner, repo: args.repo },
      title: live.title,
    },
    liveBody: live.body,
    number: args.number,
    // No ledger cache: the images a write binds are the ones in the body GitHub holds, so the live body decides.
    record: undefined,
  });
  if (recovered.kind === "refused") {
    return {
      images: [],
      problems: [`the live description has no form to find its screenshots in: ${recovered.reason}`],
    };
  }
  return descriptionImagesOf({ form: recovered.form, home });
}

/**
 * Run `github pr review-status`.
 *
 * @param deps the injected edges
 * @param rest argv after `github pr review-status`
 * @returns 0 when the receipt carries, 3 when none covers the description, 1 on a BROKEN review or a failed read,
 *   2 on a usage problem
 */
export async function runGithubPrReviewStatus({
  deps,
  rest,
}: {
  deps: GithubPrReviewStatusDeps;
  rest: readonly string[];
}): Promise<number> {
  const usage = GITHUB_PR_REVIEW_STATUS_USAGE;
  const parsed = parseGithubPrReviewStatusArgs({ rest });
  if (parsed.isErr()) {
    return failDescriptionReviewVerb({ deps, error: parsed.error, usage });
  }
  const args = parsed.value;
  const home = resolveHome({ named: args.home });
  const live = await deps.readLive({ home, number: args.number, owner: args.owner, repo: args.repo });
  if (live.isErr()) {
    return failDescriptionReviewVerb({ deps, error: live.error, usage });
  }
  const images = liveImages({ args, home, live: live.value });
  if (images.problems.length > 0) {
    for (const line of images.problems) {
      deps.writeDiagnostic({ line });
    }
    return EXIT_ERROR;
  }
  const description = liveUnderReview({ args, deps, images: images.images, live: live.value });
  const assessed = assessDescriptionReview({ description, home });
  if (assessed.isErr()) {
    return failDescriptionReviewVerb({ deps, error: assessed.error, usage });
  }
  const report = descriptionReviewStatusReport({
    coverage: assessed.value.coverage,
    githubHeadSha: live.value.headSha,
    number: args.number,
    reading: assessed.value.reading,
    repository: description.repository,
    requestedHead: description.headRef,
  });
  if (args.json) {
    deps.out({ line: safeJsonStringify({ label: "description review status", value: report }) });
  } else {
    for (const line of renderDescriptionReviewStatusText({ report })) {
      deps.out({ line });
    }
  }
  return exitCodeForDescriptionReviewStatus({ verdict: report.verdict });
}

/**
 * The exact description a write posting no inline comments would send for the live pull request: its title and body
 * as GitHub holds them, every comment already on it, at `--head` or GitHub's head, against `origin/<base>`.
 */
function liveUnderReview({
  args,
  deps,
  images,
  live,
}: {
  args: GithubPrReviewStatusArgs;
  deps: GithubPrReviewStatusDeps;
  images: ReturnType<typeof descriptionImagesOf>["images"];
  live: LiveDescription;
}): DescriptionUnderReview {
  return {
    baseBranch: live.baseBranch,
    baseRef: `origin/${live.baseBranch}`,
    body: live.body,
    comments: [],
    existingComments: live.comments,
    headRef: headRefOf({ args, live }),
    images: images.map(({ image }) => image),
    installedRulesRoot: deps.installedRulesRoot,
    repoDir: repoDirOf({ args, deps }),
    repository: `${args.owner}/${args.repo}`,
    title: live.title,
  };
}

/**
 * The commit the change set is read at. `--head` is optional by design: unnamed, the status judges GitHub's own head.
 *
 * @returns the named ref, else the live head sha
 */
function headRefOf({ args, live }: { args: GithubPrReviewStatusArgs; live: LiveDescription }): string {
  if (args.headRef === undefined) {
    return live.headSha;
  }
  return args.headRef;
}

/**
 * The checkout the rules and change set are read from. `--cwd` is optional by design: unnamed, it is the working directory.
 *
 * @returns the named checkout, else the process's working directory
 */
function repoDirOf({ args, deps }: { args: GithubPrReviewStatusArgs; deps: GithubPrReviewStatusDeps }): string {
  if (args.cwd === undefined) {
    return deps.cwd;
  }
  return args.cwd;
}

/**
 * Production edges: the working directory, this build's tree for another repository's rules, and the live read.
 *
 * @returns the deps
 */
export function productionGithubPrReviewStatusDeps(): GithubPrReviewStatusDeps {
  return {
    cwd: process.cwd(),
    installedRulesRoot: installedRulesRoot(),
    out: logger.out,
    readLive: readLiveDescription,
    writeDiagnostic: ({ line }) => {
      logger.error({ msg: line });
    },
  };
}
