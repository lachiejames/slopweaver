/**
 * `slopweaver github release` — the effectful shell, and the narrow release `github merge --admin` calls the moment
 * its own merge lands. Split out of `./holdRun.ts` along the seam the two verbs draw: that file places and reports a
 * hold, this one clears one. Every decision lives in `./holdCore.js` and `../../../outbound/github/mergeHold.js`, and
 * the injectable edges in `./holdDeps.ts`, whose header says why every write is one compare-and-set, never retried,
 * and why every transition is journalled.
 */
import { holdAgeMinutes, holdEvent, holdFor } from "../../../outbound/github/mergeHold.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { type GithubReleaseArgs, parseGithubReleaseArgs } from "./holdCore.js";
import { journal, type MergeHoldDeps, productionMergeHoldDeps, publishHoldEvent } from "./holdDeps.js";
import { GITHUB_RELEASE_USAGE } from "./holdUsage.js";

/** Where this verb's own arguments start in `process.argv`: after node, the script, the noun and the verb. */
const VERB_ARG_OFFSET = 4;

/**
 * Clear the hold on one repository, or say exactly why it was not cleared: one read, one compare-and-set.
 *
 * Exported because `github merge --admin` calls it directly the moment it lands the held pull request: the
 * verb that finished the work is the one best placed to release it, and a hold that outlives its own merge
 * is exactly the state `noteStaleHolds` (`./holdDeps.ts`) would otherwise spend half an hour discovering.
 *
 * @param deps the injectable edges
 * @param home the state home holding the register
 * @param pr the pull request whose hold this clears
 * @param repo the repository the hold governs
 * @param sha the commit it landed as, when one is known — recorded on the supervisor stream
 * @returns the process exit code
 */
export async function releaseHold({
  deps,
  home,
  pr,
  repo,
  sha,
}: {
  deps: MergeHoldDeps;
  home: string;
  pr: number;
  repo: string;
  sha: string | undefined;
}): Promise<number> {
  const read = await deps.holds.read({ home });
  if (read.isErr()) {
    deps.out({ line: `refused: ${read.error.message}` });
    return EXIT_ERROR;
  }
  const standing = holdFor({ holds: read.value.holds, repo });
  if (standing === undefined) {
    deps.out({ line: `no merge hold stands on ${repo}.` });
    return EXIT_OK;
  }
  if (standing.pr !== pr) {
    deps.out({
      line:
        `refused: ${repo}'s merge queue is held for #${String(standing.pr)}, not the requested ` +
        `#${String(pr)} — releasing it would clear a hold that is still doing its job.`,
    });
    return EXIT_ERROR;
  }
  const written = await deps.holds.replace({
    expectedRevision: read.value.revision,
    holds: read.value.holds.filter((hold) => hold !== standing),
    home,
  });
  if (written.isErr()) {
    deps.out({ line: `refused: ${written.error.message}` });
    return EXIT_ERROR;
  }
  const nowIso = deps.nowIso();
  const landed = sha === undefined ? "no landed commit was recorded" : `landed as ${sha}`;
  await journal({ deps, hold: standing, home, kind: "released", nowIso, sha });
  await publishHoldEvent({
    deps,
    event: holdEvent({
      hold: standing,
      kind: "released",
      nowIso,
      why:
        `${repo}#${String(pr)} released the merge queue after ${String(holdAgeMinutes({ hold: standing, nowIso }))}m — ` +
        `${landed}. Every pull request in that repository may merge through the door again.`,
    }),
    home,
  });
  deps.out({ line: `released: ${repo}#${String(pr)} no longer holds the merge queue — ${landed}.` });
  return EXIT_OK;
}

/**
 * Clear the hold ONLY when the pull request named is the one holding this repository's queue.
 *
 * The narrow shape `github merge --admin` calls the moment its own merge lands: a merge that succeeded
 * because no hold stood, or because somebody acknowledged their way past one, must not clear a hold that is
 * still doing its job for another pull request. The door releasing its own hold is half of what this whole
 * mechanism replaces — the second round of hand-typed messages carrying the landed SHA.
 *
 * The merge has already landed, so a hold that could not be read here is narrated as a warning naming the release
 * command, never a failure of the merge.
 *
 * @param deps the injectable edges
 * @param home the state home holding the register
 * @param pr the pull request that just landed
 * @param repo the repository it landed in
 * @param sha the commit it landed as, recorded on the supervisor stream
 */
export async function releaseHeldPullRequest({
  deps,
  home,
  pr,
  repo,
  sha,
}: {
  deps: MergeHoldDeps;
  home: string;
  pr: number;
  repo: string;
  sha: string;
}): Promise<void> {
  const read = await deps.holds.read({ home });
  if (read.isErr()) {
    deps.out({
      line:
        `warning: ${read.error.message} — if ${repo}#${String(pr)} held the queue, release it with ` +
        `\`slopweaver github release --pr ${String(pr)} --repo ${repo} --sha ${sha}\``,
    });
    return;
  }
  if (holdFor({ holds: read.value.holds, repo })?.pr !== pr) {
    return;
  }
  await releaseHold({ deps, home, pr, repo, sha });
}

/**
 * The whole `github release` verb, with its edges injected.
 *
 * @param argv the FULL process argv; this verb's own arguments start at {@link VERB_ARG_OFFSET}
 * @param deps the injectable edges — hold register, journal, stream, clock and output sink
 * @returns the process exit code
 */
export async function runGithubRelease({
  argv,
  deps,
}: {
  argv: readonly string[];
  deps: MergeHoldDeps;
}): Promise<number> {
  const parsed = parseGithubReleaseArgs({ rest: argv.slice(VERB_ARG_OFFSET) });
  if (parsed.isErr()) {
    for (const line of parsed.error) {
      deps.out({ line });
    }
    deps.out({ line: GITHUB_RELEASE_USAGE });
    return EXIT_USAGE;
  }
  const args: GithubReleaseArgs = parsed.value;
  return releaseHold({ deps, home: resolveHome({ named: args.home }), pr: args.pr, repo: args.repo, sha: args.sha });
}

/**
 * The registered `release` command, over the production edges. Only `run` — every other field lives in
 * `../../manifests/github.js`.
 */
export const githubReleaseCommand = defineCommand({
  run: (argv: readonly string[]) => runGithubRelease({ argv, deps: productionMergeHoldDeps() }),
});
