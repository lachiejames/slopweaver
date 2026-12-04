/**
 * The edges only `slopweaver github lap --train` reaches, for production: publishing the simulated chain's last
 * commit on its train branch, reading its workflow at that commit, and the GitHub surface the train dispatches and reads through. `./lapShell.ts` spreads
 * them into the lap's deps; the decisions are `./lapTrainCore.ts`'s and the orchestration `./lapTrainRun.ts`'s.
 *
 * ## Why the publish is a plain `git push`, not `admit/githubPush.ts`'s `pushAndVerify`
 *
 * `pushAndVerify` judges the checkout's working tree against its HEAD and runs the hook over the files on disk,
 * because the commit it pushes IS that HEAD. A train's commit is none of the checkout's: it is a squash simulated in
 * memory. So the push goes through git, which runs the repository's own `pre-push` hook exactly as for any push,
 * `--no-verify` never added: its `old-history-push` command judges the pushed sha from git's own stdin, and the hook
 * refuses a dirty checkout as it would anywhere. The commit's content is the members' heads squashed cleanly onto the
 * base, each head already pushed through that same hook.
 */

import { err, ok, type Result } from "../../../lib/result.js";
import { makeGithubTrainApi } from "../../../outbound/github/lapTrainApi.js";
import { githubWritePrivacy } from "../../../outbound/github/writePrivacy.js";
import type { GithubLapDeps } from "./lapDeps.js";
import { type LapError, LapErrors } from "./lapErrors.js";
import { runLapCommand, runLapRead } from "./lapProcess.js";
import { TRAIN_WORKFLOW_PATH } from "./lapTrainSplit.js";

/** The remote a train is published to: the one the lap fetched its base and members from. */
const TRAIN_REMOTE = "origin";

/**
 * The URL a push to the train remote goes to, resolved once so the reads before and after the push ask the very
 * remote the push wrote to: `ls-remote origin` reads the FETCH url, which a `pushurl` can point elsewhere.
 */
function trainPushUrl({ cwd }: { cwd: string }): Result<string, LapError> {
  return runLapCommand({ args: ["remote", "get-url", "--push", TRAIN_REMOTE], cwd, file: "git" }).andThen((url) => {
    if (url.length === 0) {
      return err(LapErrors.refused({ reason: `${TRAIN_REMOTE} has no push url, so the train has nowhere to publish` }));
    }
    return ok(url);
  });
}

/** The tip of `branch` at `url`, or undefined when that remote has no such branch. */
function remoteTip({
  cwd,
  url,
  branch,
}: {
  cwd: string;
  url: string;
  branch: string;
}): Result<string | undefined, LapError> {
  return runLapCommand({ args: ["ls-remote", url, `refs/heads/${branch}`], cwd, file: "git" }).map((text) => {
    if (text.length === 0) {
      return undefined;
    }
    // A non-empty line always splits into at least one field.
    return text.split(/\s+/u)[0]!;
  });
}

/**
 * Publish `sha` on `branch` and read the remote back, every read and the push against the one resolved push url. A
 * branch already there is reused only when its tip is exactly `sha`; otherwise the push carries an exact ABSENT-ref
 * lease, so it can create the branch and never move one.
 *
 * @param cwd the checkout the lap fetched into, which holds `sha`
 * @param branch the train branch
 * @param sha the full sha of the simulated chain's last commit
 * @returns nothing once the remote reports `branch` at exactly `sha`, or why it does not
 */
function publishTrain({ cwd, branch, sha }: { cwd: string; branch: string; sha: string }): Result<void, LapError> {
  const resolved = trainPushUrl({ cwd });
  if (resolved.isErr()) {
    return err(resolved.error);
  }
  const url = resolved.value;
  const before = remoteTip({ branch, cwd, url });
  if (before.isErr()) {
    return err(before.error);
  }
  if (before.value !== undefined) {
    return before.value === sha
      ? ok(undefined)
      : err(
          LapErrors.refused({
            reason: `${branch} already exists at ${before.value}, not the train's ${sha}; it was left untouched`,
          }),
        );
  }
  const ref = `refs/heads/${branch}`;
  const pushed = runLapCommand({
    args: ["push", `--force-with-lease=${ref}:`, url, `${sha}^{commit}:${ref}`],
    cwd,
    file: "git",
  });
  if (pushed.isErr()) {
    return err(pushed.error);
  }
  const after = remoteTip({ branch, cwd, url });
  if (after.isErr()) {
    return err(after.error);
  }
  if (after.value === sha) {
    return ok(undefined);
  }
  let reported = "no such branch";
  if (after.value !== undefined) {
    reported = after.value;
  }
  return err(
    LapErrors.refused({ reason: `the push of ${branch} ended, but the remote reports ${reported}, not ${sha}` }),
  );
}

/**
 * The train workflow's text at `sha`, read with `--no-replace-objects` so a local `refs/replace/<sha>` cannot
 * substitute another commit's file.
 *
 * @param cwd the checkout the lap fetched into, which holds `sha`
 * @param sha the simulated chain's last commit
 * @returns the workflow's text, or the read that failed
 */
function trainWorkflowText({ cwd, sha }: { cwd: string; sha: string }): Result<string, LapError> {
  return runLapRead({
    args: ["--no-replace-objects", "cat-file", "blob", `${sha}:${TRAIN_WORKFLOW_PATH}`],
    cwd,
    file: "git",
  }).map((bytes) => Buffer.from(bytes).toString("utf8"));
}

/**
 * The train seams over the repository at `cwd`.
 *
 * @param cwd the checkout every git read and write runs in
 * @returns the four seams `./lapDeps.ts` declares for a train. `registerTeardown` hands the teardown straight back:
 *   the registry a stop signal drains is laid over it by `./lapCleanupDeps.ts`, never here
 */
export function lapTrainSeams({
  cwd,
}: {
  cwd: string;
}): Pick<GithubLapDeps, "makeTrainApi" | "publishTrain" | "registerTeardown" | "trainWorkflowText"> {
  return {
    makeTrainApi: ({ home, token }) => makeGithubTrainApi({ privacy: githubWritePrivacy({ home }), token }),
    publishTrain: ({ branch, sha }) => Promise.resolve(publishTrain({ branch, cwd, sha })),
    registerTeardown: ({ dispose }) => dispose,
    trainWorkflowText: ({ sha }) => trainWorkflowText({ cwd, sha }),
  };
}
