/*
 * The train's GitHub surface behind the lap's wall deadline: every method, so a dispatch or a run read riding a
 * dead socket ends in a typed timeout naming its own operation rather than a train that waits forever.
 */
import { ResultAsync } from "neverthrow";
import { describe, expect, it } from "vitest";

import type { IngestError } from "../../../../lib/ingestError.js";
import { unwrapErr } from "../../../../lib/result.js";
import type { GithubLiveError } from "../../../../live/github/errors.js";
import type { LapDeadlineTimer } from "../../../../outbound/github/lapApiDeadline.js";
import { boundedTrainApi, type GithubTrainApi } from "../../../../outbound/github/lapTrainApi.js";

/** A GitHub call that never settles. */
function hung<T, E>(): ResultAsync<T, E> {
  return new ResultAsync(new Promise(() => undefined));
}

/** A deadline that elapses at once, so only it can end a hung call. */
const ELAPSED: LapDeadlineTimer = () => ({ cancel: () => undefined, elapsed: Promise.resolve() });

const HUNG: GithubTrainApi = {
  branchTip: () => hung(),
  cancelRun: () => hung(),
  deleteBranchAtTip: () => hung(),
  dispatch: () => hung(),
  jobs: () => hung(),
  memberChecks: () => hung(),
  requiredContexts: () => hung(),
  run: () => hung(),
};

const REPO = { owner: "acme", repo: "widgets" };

/** One call per method, each naming the operation its timeout must carry. */
const CALLS: readonly {
  readonly operation: string;
  readonly call: (api: GithubTrainApi) => ResultAsync<undefined, IngestError | GithubLiveError>;
}[] = [
  { call: (api) => api.branchTip({ ...REPO, branch: "train/x" }).map(() => undefined), operation: "branchTip" },
  { call: (api) => api.cancelRun({ ...REPO, runId: 7 }).map(() => undefined), operation: "cancelRun" },
  {
    call: (api) => api.deleteBranchAtTip({ ...REPO, branch: "train/x", tip: "a" }).map(() => undefined),
    operation: "deleteBranchAtTip",
  },
  {
    call: (api) =>
      api.dispatch({ ...REPO, inputs: { base_sha: "a" }, ref: "train/x", workflow: "ci.yml" }).map(() => undefined),
    operation: "dispatch",
  },
  { call: (api) => api.jobs({ ...REPO, attempt: 1, runId: 7 }).map(() => undefined), operation: "jobs" },
  { call: (api) => api.memberChecks({ ...REPO, number: 7 }).map(() => undefined), operation: "memberChecks" },
  {
    call: (api) => api.requiredContexts({ ...REPO, branch: "main" }).map(() => undefined),
    operation: "requiredContexts",
  },
  { call: (api) => api.run({ ...REPO, runId: 7 }).map(() => undefined), operation: "run" },
];

describe("boundedTrainApi", () => {
  it("covers every method of the train's GitHub surface", () => {
    expect(CALLS.map(({ operation }) => operation)).toEqual(Object.keys(HUNG).toSorted());
  });

  it.each(CALLS)("ends a hung $operation in its own typed timeout", async ({ call, operation }) => {
    const result = await call(boundedTrainApi({ api: HUNG, ms: 60_000, timer: ELAPSED }));
    const failure: { readonly code?: string; readonly message: string; readonly operation?: string } =
      unwrapErr(result);
    expect(failure.code).toBe("LAP_GITHUB_TIMEOUT");
    expect(failure.operation).toBe(`github.lap.train.${operation}`);
  });
});
