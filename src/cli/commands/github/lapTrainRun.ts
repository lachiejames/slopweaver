/**
 * `slopweaver github lap --train` under the machine's lap lock: the simulated chain's last commit tested on ONE hosted
 * Actions run instead of the lanes on this machine, and the members landed in order only when that run is green.
 *
 * In order: read every context the base requires, refusing an empty or unreadable set, and split it by whether
 * `ci.yml` at the tested commit has a job of that name (`./lapTrainSplit.ts`), refusing a split that leaves the run
 * nothing to judge; publish the tested commit on `train/<tested>` and read it back; dispatch `ci.yml` there with the
 * base tip as `base_sha`, keeping the run's id; judge that run and its jobs on the contexts it declares
 * (`./lapTrainCore.ts`'s `trainVerdict`) until it is green, red, or past its deadline; on red or the deadline, cancel
 * the run if it is still going (`./lapTrainCancel.ts`); delete the branch, but only while it is still at the tested
 * commit; and on green with the branch gone, no context newly required since the first read, and every context the
 * workflow has no job for read passed on each member's own head (`./lapTrainMembers.ts`), land every member through
 * `./lapBatchLand.ts`, exactly as a lap run here does, re-reading those contexts on each member immediately before
 * its own merge. A publish that failed still removes `train/<tested>` if it stands at the tested commit, because the push
 * may have landed before a later read failed; and a delete that was refused or failed stops the train before anything
 * lands.
 *
 * Nothing is posted on a member's head and no lane or throwaway store starts here: the run's own jobs, and each
 * member's own checks for a context the run cannot show, are the evidence, and the lock is held throughout, so no other lap moves the base between the run and the landings.
 *
 * The branch's delete is registered with the lap's cleanup before the publish is attempted (`./lapTrainBranch.ts`), so a
 * SIGINT, SIGTERM or SIGHUP drain removes it as the `finally` would, and names it when it moved. A SIGKILL, which no
 * handler sees, leaves it standing: that is the residue, and `train/<tested>` names the commit to delete it by.
 */

import { DEFAULT_GATES } from "../../../admit/door.js";
import { notPerformedLines } from "../../../admit/doorRefusal.js";
import { throughDoor } from "../../../admit/effects.js";
import type { DoorRequest } from "../../../admit/types.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { nextChecksPollDelayMs } from "../../../live/github/checks.js";
import type { GithubTrainApi } from "../../../outbound/github/lapTrainApi.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { landBatch } from "./lapBatchLand.js";
import type { LapBatch } from "./lapBatchPhases.js";
import type { LapSession } from "./lapDeps.js";
import { diagnose } from "./lapPhases.js";
import { holdTrainBranch, removeTrainBranch } from "./lapTrainBranch.js";
import { cancelUnfinishedRun } from "./lapTrainCancel.js";
import {
  TRAIN_ATTEMPT,
  TRAIN_WORKFLOW,
  type TrainVerdict,
  trainBranch,
  trainDoorRequest,
  trainVerdict,
} from "./lapTrainCore.js";
import { memberRecheck, membersUnshown } from "./lapTrainMembers.js";
import { trainSplit } from "./lapTrainPreflight.js";
import type { TrainContextSplit } from "./lapTrainSplit.js";

/**
 * How long the train waits on its run before landing nothing. Derived, not measured: `ci.yml`'s longest lane
 * ceiling is 20 minutes and `build` adds 10 after the lanes it needs, so a run that has not finished in twice that
 * is queued or stuck. Reproduce the inputs with `grep -n timeout-minutes .github/workflows/ci.yml`.
 */
export const TRAIN_RUN_TIMEOUT_MS = 60 * 60_000;

/** How the wait on the run ends: green to land, or red with every reason. */
type TrainEnd = Exclude<TrainVerdict, { readonly kind: "waiting" }>;

/** The pieces of one train every phase reads. */
interface TrainContext {
  readonly session: LapSession;
  readonly batch: LapBatch;
  readonly api: GithubTrainApi;
  readonly branch: string;
  readonly request: DoorRequest;
}

/**
 * One train write through the door, answering the refusal lines when the door did not admit it.
 *
 * @returns what the write answered, or each line saying why it was not performed or failed
 */
async function throughTrainDoor<T>({
  train,
  perform,
}: {
  train: TrainContext;
  perform: () => Promise<Result<T, { readonly message: string }>>;
}): Promise<Result<T>> {
  const { session, request } = train;
  const through = await throughDoor({
    gates: DEFAULT_GATES,
    home: session.home,
    ledger: session.deps.doorLedger,
    perform,
    request,
  });
  if (!through.performed) {
    return err([...notPerformedLines({ command: "slopweaver github lap", through })]);
  }
  return through.result.mapErr((error) => [error.message]);
}

/** Read the run and its jobs until the verdict is green or red, or the deadline passes with the run unfinished. */
async function awaitVerdict({
  train,
  runId,
  htmlUrl,
  requiredContexts,
}: {
  train: TrainContext;
  runId: number;
  htmlUrl: string;
  requiredContexts: readonly string[];
}): Promise<TrainEnd> {
  const { session, batch, api } = train;
  const { deps } = session;
  const at = { owner: session.args.owner, repo: session.args.repo, runId };
  const startedMs = deps.now().getTime();
  let printed = "";
  for (let attempt = 0; ; attempt += 1) {
    // The run before its jobs, never after: a run that reads completed here creates no job the read below can miss.
    const run = await api.run(at);
    if (run.isErr()) {
      return { kind: "red", lines: [`the run could not be read: ${run.error.message} (${htmlUrl})`] };
    }
    const jobs = await api.jobs({ ...at, attempt: TRAIN_ATTEMPT });
    if (jobs.isErr()) {
      return { kind: "red", lines: [`the run's jobs could not be read: ${jobs.error.message} (${htmlUrl})`] };
    }
    const verdict = trainVerdict({
      expectedSha: batch.tested,
      jobs: jobs.value.jobs,
      jobsTruncated: jobs.value.truncated,
      requiredContexts,
      run: run.value,
    });
    if (verdict.kind !== "waiting") {
      return verdict;
    }
    if (deps.now().getTime() - startedMs >= TRAIN_RUN_TIMEOUT_MS) {
      const minutes = String(TRAIN_RUN_TIMEOUT_MS / 60_000);
      return { kind: "red", lines: [`still ${verdict.line} after ${minutes} minutes, so nothing lands`] };
    }
    if (verdict.line !== printed) {
      deps.out(`github lap: train ${verdict.line}`);
      printed = verdict.line;
    }
    await deps.wait({ ms: nextChecksPollDelayMs({ attempt }) });
  }
}

/** Each reason the train branch may survive, as the line the train prints after its verdict. */
function trainBranchLines({ survives }: { survives: readonly string[] }): readonly string[] {
  return survives.map((line) => `github lap: train branch — ${line}`);
}

/**
 * Hold the train branch's removal with whatever a stop signal drains, before the publish is attempted: a push can
 * succeed and the read after it fail, so a branch the train may have created is covered from its first write.
 *
 * @returns the removal, answering one line per reason the branch may survive
 */
function holdBranch({ train }: { train: TrainContext }): () => Promise<readonly string[]> {
  const { session, batch, api, branch } = train;
  const at = { branch, owner: session.args.owner, repo: session.args.repo };
  return holdTrainBranch({
    branch,
    deps: session.deps,
    remove: () =>
      removeTrainBranch({
        api,
        at,
        deleteThroughDoor: () =>
          throughTrainDoor({ perform: async () => api.deleteBranchAtTip({ ...at, tip: batch.tested }), train }),
        deps: session.deps,
        tested: batch.tested,
      }),
  });
}

/** Print why the train stopped before landing anything, and answer the error exit. */
function stopped({ session, lines }: { session: LapSession; lines: readonly string[] }): number {
  diagnose({ deps: session.deps, lines: lines.map((line) => `github lap: train stopped, nothing landed — ${line}`) });
  return EXIT_ERROR;
}

/**
 * Dispatch the run on the published branch and wait for its verdict, cancelling the run when the verdict is red while
 * it is still going.
 *
 * @returns the green verdict's line, or each line saying why the run did not prove the batch green, followed by what
 *   happened to the run
 */
async function dispatchAndJudge({
  train,
  requiredContexts,
}: {
  train: TrainContext;
  requiredContexts: readonly string[];
}): Promise<Result<string>> {
  const { session, batch, api, branch } = train;
  const dispatched = await throughTrainDoor({
    perform: async () =>
      api.dispatch({
        inputs: { base_sha: batch.baseTip },
        owner: session.args.owner,
        ref: branch,
        repo: session.args.repo,
        workflow: TRAIN_WORKFLOW,
      }),
    train,
  });
  if (dispatched.isErr()) {
    return err(dispatched.error);
  }
  const { runId, htmlUrl } = dispatched.value;
  session.deps.out(`github lap: dispatched ${TRAIN_WORKFLOW} on ${branch} as ${htmlUrl}`);
  const verdict = await awaitVerdict({ htmlUrl, requiredContexts, runId, train });
  if (verdict.kind === "green") {
    return ok(verdict.line);
  }
  const at = { owner: session.args.owner, repo: session.args.repo, runId };
  const cancel = await cancelUnfinishedRun({
    api,
    at,
    cancelThroughDoor: () => throughTrainDoor({ perform: async () => api.cancelRun(at), train }),
    deps: session.deps,
    htmlUrl,
  });
  return err([...verdict.lines, ...cancel]);
}

/**
 * Judge the published branch's run, delete the branch whatever the run ended in, and only then land: a branch whose
 * delete was refused or failed stops the train before any member lands.
 *
 * @returns `EXIT_OK` only when the run was green, the branch is gone, and with `--land` every member landed
 */
async function judgeCleanThenLand({
  train,
  split,
  removeBranch,
}: {
  train: TrainContext;
  split: TrainContextSplit & { readonly all: readonly string[] };
  removeBranch: () => Promise<readonly string[]>;
}): Promise<number> {
  const { session, batch } = train;
  const { deps } = session;
  let judged: Result<string>;
  let survives: readonly string[] = [];
  try {
    judged = await dispatchAndJudge({ requiredContexts: split.onRun, train });
  } finally {
    survives = await removeBranch();
  }
  const branchLines = trainBranchLines({ survives });
  if (judged.isErr()) {
    const code = stopped({ lines: judged.error, session });
    diagnose({ deps, lines: branchLines });
    return code;
  }
  deps.out(`github lap: train green — ${judged.value}`);
  if (!session.args.land) {
    diagnose({ deps, lines: branchLines });
    return EXIT_OK;
  }
  if (survives.length > 0) {
    return stopped({
      lines: survives.map((line) => `the train branch was not removed, so nothing lands: ${line}`),
      session,
    });
  }
  const uncovered = await contextsAddedSince({ requiredContexts: split.all, train });
  if (uncovered.length > 0) {
    return stopped({ lines: uncovered, session });
  }
  const { api } = train;
  const unshown = await membersUnshown({ api, batch, perMember: split.perMember, session });
  if (unshown.length > 0) {
    return stopped({ lines: unshown, session });
  }
  const beforeMerge = memberRecheck({ api, perMember: split.perMember, session });
  return landBatch({ batch, beforeMerge, invalidateUnlanded: false, session });
}

/**
 * Read the base's required contexts again just before landing, so a context the base began requiring while the run
 * was judged cannot land a batch that run never proved.
 *
 * @param requiredContexts the set the run was judged against
 * @returns one line per reason the landing stops, empty when the base requires nothing the run was not judged on
 */
async function contextsAddedSince({
  train,
  requiredContexts,
}: {
  train: TrainContext;
  requiredContexts: readonly string[];
}): Promise<readonly string[]> {
  const { session, batch, api } = train;
  const reread = await api.requiredContexts({
    branch: batch.baseRef,
    owner: session.args.owner,
    repo: session.args.repo,
  });
  if (reread.isErr()) {
    return [`the contexts ${batch.baseRef} requires could not be read again before landing: ${reread.error.message}`];
  }
  const added = reread.value.contexts.filter((context) => !requiredContexts.includes(context));
  if (added.length === 0) {
    return [];
  }
  return [`${batch.baseRef} now requires ${added.join(", ")}, which the run was not judged on`];
}

/**
 * Run one hosted train over a simulated batch, the lap lock already advanced to `running` by the caller.
 *
 * @param session the lap session, its refs the batch's base tip and tested commit
 * @param batch the simulated chain whose last commit the run tests
 * @param api the train's GitHub surface
 * @returns `EXIT_OK` only when the run was green and, with `--land`, the branch is gone and every member landed as
 * the chain predicted
 */
export async function runHostedTrain({
  session,
  batch,
  api,
}: {
  session: LapSession;
  batch: LapBatch;
  api: GithubTrainApi;
}): Promise<number> {
  const { args, deps, home } = session;
  const required = await api.requiredContexts({ branch: batch.baseRef, owner: args.owner, repo: args.repo });
  if (required.isErr()) {
    diagnose({
      deps,
      lines: [
        `github lap: train refused, nothing published — the contexts ${batch.baseRef} requires could not be read: ${required.error.message}`,
      ],
    });
    return EXIT_ERROR;
  }
  const split = trainSplit({ batch, required: required.value.contexts });
  if (split.isErr()) {
    diagnose({ deps, lines: [`github lap: train refused, nothing published — ${split.error.message}`] });
    return EXIT_ERROR;
  }
  const branch = trainBranch({ tested: batch.tested });
  const train: TrainContext = {
    api,
    batch,
    branch,
    request: trainDoorRequest({
      baseTip: batch.baseTip,
      branch,
      home,
      owner: args.owner,
      repo: args.repo,
      tested: batch.tested,
    }),
    session,
  };
  const removeBranch = holdBranch({ train });
  const published = await throughTrainDoor({
    perform: () => deps.publishTrain({ branch, sha: batch.tested }),
    train,
  });
  if (published.isErr()) {
    const survives = await removeBranch();
    const code = stopped({ lines: published.error, session });
    diagnose({ deps, lines: trainBranchLines({ survives }) });
    return code;
  }
  deps.out(`github lap: published ${batch.tested.slice(0, 10)} on ${branch}`);
  return judgeCleanThenLand({ removeBranch, split: split.value, train });
}
