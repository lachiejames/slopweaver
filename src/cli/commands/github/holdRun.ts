/**
 * `slopweaver github hold` — the effectful shell; `github release` is `./releaseRun.ts`. Every decision lives in
 * `./holdCore.js` and `../../../outbound/github/mergeHold.js`; this file resolves the home, reads the clock
 * and this session's own id, replaces the hold register and publishes to the supervisor stream.
 *
 * The injectable edges, the journal append and the shared LOOK at the hold live in `./holdDeps.ts`, whose header
 * says why nothing polls a hold, why every write is one compare-and-set, and why every transition is journalled.
 *
 * ## A placement and a release are each ONE compare-and-set, never retried
 *
 * Each reads the holds with their revision, decides, and writes the whole set back pinned to that revision. A
 * placement also carries any stale marking its read owed in that same write. A write another hold or release beat
 * is refused with "re-run" and nothing is written, because re-judging against a register that moved is a decision
 * the operator re-runs, not one this verb makes twice.
 *
 * ## `--status` asks whether the HOLDER is still alive
 *
 * A hold belongs to a session, and the measured failure that retired the hand-run lane was
 * head-of-line blocking behind holders that had gone away (`skills/github/reference/merge-hold.md`). The
 * liveness verdict comes from the same live-session registry every other surface asks
 * (`measurement/sessions.ts`), and it is REPORTED, never acted on: a dead holder's hold keeps refusing
 * exactly as it did, because expiring it automatically would make holding safer to reach for, and the hold
 * is the exception rather than the lane.
 */
import { holdLedgerRenderedLines } from "../../../outbound/github/holdLedger.js";
import {
  holdEvent,
  holdFor,
  holdReport,
  holdStatusJson,
  holdStatusLines,
  type MergeHold,
} from "../../../outbound/github/mergeHold.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { githubVerbErrorLines } from "./errors.js";
import { type GithubHoldArgs, holderNamedBy, parseGithubHoldArgs } from "./holdCore.js";
import {
  commitNotedHolds,
  journal,
  type MergeHoldDeps,
  noteStaleHolds,
  productionMergeHoldDeps,
  publishHoldEvent,
  readNotedHolds,
} from "./holdDeps.js";
import { GITHUB_HOLD_USAGE } from "./holdUsage.js";

/** Where these verbs' own arguments start in `process.argv`: after node, the script, the noun and the verb. */
const VERB_ARG_OFFSET = 4;

/** `--status`: report every standing hold, having first warned about any that has stood too long. */
async function reportStatus({
  args,
  deps,
  home,
}: {
  args: Extract<GithubHoldArgs, { mode: "status" }>;
  deps: MergeHoldDeps;
  home: string;
}): Promise<number> {
  const holds = await noteStaleHolds({ deps, home });
  if (holds.isErr()) {
    deps.out({ line: `refused: ${holds.error.message}` });
    return EXIT_ERROR;
  }
  const nowIso = deps.nowIso();
  const reports = holds.value.map((hold) =>
    holdReport({ hold, holderLive: deps.holderLive({ holder: hold.holder }), nowIso }),
  );
  if (args.asJson) {
    deps.out({ line: holdStatusJson({ reports }) });
    return EXIT_OK;
  }
  for (const line of holdStatusLines({ reports })) {
    deps.out({ line });
  }
  return EXIT_OK;
}

/** `--history`: report the journalled transitions, so a released hold's duration survives its release. */
async function reportHistory({
  args,
  deps,
  home,
}: {
  args: Extract<GithubHoldArgs, { mode: "history" }>;
  deps: MergeHoldDeps;
  home: string;
}): Promise<number> {
  const rows = await deps.holdLedger.recent({ home, limit: args.limit });
  if (rows.isErr()) {
    deps.out({ line: `refused: ${rows.error.message}` });
    return EXIT_ERROR;
  }
  if (args.asJson) {
    deps.out({ line: JSON.stringify({ rows: rows.value }) });
    return EXIT_OK;
  }
  for (const line of holdLedgerRenderedLines({ rows: rows.value })) {
    deps.out({ line });
  }
  return EXIT_OK;
}

/**
 * Report a hold that already stands over the repository a placement names.
 *
 * Split from {@link placeHold} so the two shapes stay visibly different: re-holding the SAME pull request is
 * a no-op that succeeds, and holding a DIFFERENT one is a refusal — folding them into one branch is how a
 * caller ends up believing its own hold is standing when somebody else's is.
 */
function reportStandingHold({
  args,
  deps,
  standing,
}: {
  args: Extract<GithubHoldArgs, { mode: "place" }>;
  deps: MergeHoldDeps;
  standing: MergeHold;
}): number {
  if (standing.pr === args.pr) {
    deps.out({
      line:
        `${standing.repo}#${String(standing.pr)} is already held — placed by ${standing.holder} at ` +
        `${standing.atIso}: ${standing.why}`,
    });
    return EXIT_OK;
  }
  deps.out({
    line:
      `refused: ${standing.repo}#${String(standing.pr)} already holds this repository's merge queue — ` +
      `placed by ${standing.holder} at ${standing.atIso}: ${standing.why}`,
  });
  deps.out({
    line: `release it first with \`slopweaver github release --pr ${String(standing.pr)} --repo ${standing.repo}\`.`,
  });
  return EXIT_ERROR;
}

/** What a successful placement prints. */
function reportPlaced({
  args,
  deps,
  hold,
}: {
  args: Extract<GithubHoldArgs, { mode: "place" }>;
  deps: MergeHoldDeps;
  hold: MergeHold;
}): number {
  if (args.asJson) {
    deps.out({ line: JSON.stringify({ held: hold }) });
    return EXIT_OK;
  }
  deps.out({
    line:
      `held: ${hold.repo}#${String(hold.pr)} owns the merge queue — every other pull request in that ` +
      "repository is refused by `slopweaver github merge` and `slopweaver github enqueue` until it is released.",
  });
  deps.out({
    line:
      "the hold refuses THOSE verbs only: `gh pr merge`, GitHub's own 'Merge when ready' button and an " +
      "administrator override still bypass it entirely.",
  });
  return EXIT_OK;
}

/** Place a hold — one read, one compare-and-set carrying any stale marking — or report the one that stands. */
async function placeHold({
  args,
  deps,
  home,
}: {
  args: Extract<GithubHoldArgs, { mode: "place" }>;
  deps: MergeHoldDeps;
  home: string;
}): Promise<number> {
  const noted = await readNotedHolds({ deps, home });
  if (noted.isErr()) {
    deps.out({ line: `refused: ${noted.error.message}` });
    return EXIT_ERROR;
  }
  const standing = holdFor({ holds: noted.value.holds, repo: args.repo });
  if (standing !== undefined) {
    // The read still owes any stale warning it found; a lost write here only means another reader owes it instead.
    if (noted.value.owed.length > 0) {
      const marked = await commitNotedHolds({ deps, holds: noted.value.holds, home, noted: noted.value });
      if (marked.isErr()) {
        deps.out({ line: `warning: ${marked.error.message}` });
      }
    }
    return reportStandingHold({ args, deps, standing });
  }
  const nowIso = deps.nowIso();
  const hold: MergeHold = {
    atIso: nowIso,
    holder: holderNamedBy({ sessionId: deps.sessionId() }),
    pr: args.pr,
    repo: args.repo,
    staleMinutes: args.staleMinutes,
    staleWarnedAtIso: undefined,
    why: args.why,
  };
  const written = await commitNotedHolds({ deps, holds: [...noted.value.holds, hold], home, noted: noted.value });
  if (written.isErr()) {
    deps.out({ line: `refused: ${written.error.message}` });
    return EXIT_ERROR;
  }
  await journal({ deps, hold, home, kind: "held", nowIso });
  await publishHoldEvent({
    deps,
    event: holdEvent({
      hold,
      kind: "held",
      nowIso,
      why:
        `${hold.repo}#${String(hold.pr)} now owns the merge queue, held by ${hold.holder}: ${hold.why}. ` +
        "Every other pull request in that repository is refused at `slopweaver github merge` and at " +
        "`slopweaver github enqueue`.",
    }),
    home,
  });
  return reportPlaced({ args, deps, hold });
}

/**
 * The whole `github hold` verb, with its edges injected.
 *
 * @param argv the FULL process argv; this verb's own arguments start at {@link VERB_ARG_OFFSET}
 * @param deps the injectable edges — hold register, journal, stream, clock, session id and output sink
 * @returns the process exit code
 */
export async function runGithubHold({ argv, deps }: { argv: readonly string[]; deps: MergeHoldDeps }): Promise<number> {
  const parsed = parseGithubHoldArgs({ rest: argv.slice(VERB_ARG_OFFSET) });
  if (parsed.isErr()) {
    for (const line of githubVerbErrorLines({ error: parsed.error })) {
      deps.out({ line });
    }
    deps.out({ line: GITHUB_HOLD_USAGE });
    return EXIT_USAGE;
  }
  const args = parsed.value;
  const home = resolveHome({ named: args.home });
  if (args.mode === "status") {
    return reportStatus({ args, deps, home });
  }
  if (args.mode === "history") {
    return reportHistory({ args, deps, home });
  }
  return placeHold({ args, deps, home });
}

/**
 * The registered `hold` command, over the production edges. Only `run` — every other field lives in
 * `../../manifests/githubPullRequestActions.js`.
 */
export const githubHoldCommand = defineCommand({
  run: (argv: readonly string[]) => runGithubHold({ argv, deps: productionMergeHoldDeps() }),
});
