/*
 * How a train divides its base's required contexts before anything is published (`lapTrainPreflight.ts`), each
 * refusal built by the domain's own factory (`lapTrainErrors.ts`): the train's split refuses an empty set, a batch
 * with no workflow read and a split leaving the run nothing to judge, and the preflight notes each context the
 * members will carry.
 */
import { describe, expect, it } from "vitest";

import type { LapBatch } from "../../../../../cli/commands/github/lapBatchPhases.js";
import { LapTrainErrors } from "../../../../../cli/commands/github/lapTrainErrors.js";
import { trainSplit, trainSplitVerdict } from "../../../../../cli/commands/github/lapTrainPreflight.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

const TESTED = "d".repeat(40);

/** A batch tested at `TESTED` over main, whose preflight read `trainJobs`. */
function batch({ trainJobs }: { trainJobs: readonly string[] | undefined }): LapBatch {
  return { baseRef: "main", baseTip: "b".repeat(40), members: [], notes: [], tested: TESTED, trainJobs };
}

describe("trainSplit", () => {
  it("splits the required set by the workflow's jobs, keeping the whole set beside it", () => {
    const split = trainSplit({ batch: batch({ trainJobs: ["build", "lint"] }), required: ["build", "dev-gate"] });
    expect(unwrap(split)).toEqual({ all: ["build", "dev-gate"], onRun: ["build"], perMember: ["dev-gate"] });
  });

  it("refuses an empty required set, a batch with no workflow read, and a split leaving the run nothing", () => {
    expect([
      unwrapErr(trainSplit({ batch: batch({ trainJobs: ["build"] }), required: [] })),
      unwrapErr(trainSplit({ batch: batch({ trainJobs: undefined }), required: ["build"] })),
      unwrapErr(trainSplit({ batch: batch({ trainJobs: ["build"] }), required: ["dev-gate"] })),
    ]).toEqual([
      LapTrainErrors.nothingRequired({ baseRef: "main" }),
      LapTrainErrors.workflowUnread({ tested: TESTED }),
      LapTrainErrors.nothingOnRun({ baseRef: "main", tested: TESTED }),
    ]);
  });

  it("words each refusal for the reader", () => {
    expect(LapTrainErrors.nothingOnRun({ baseRef: "main", tested: TESTED }).message).toBe(
      "no context main requires is a job of ci.yml at dddddddddd, so no run could prove it green",
    );
  });
});

describe("trainSplitVerdict", () => {
  const facts = {
    baseRef: "main",
    headSha: TESTED,
    required: [{ context: "build" }, { context: "dev-gate" }],
  };

  it("says nothing for a lap run here", () => {
    expect(trainSplitVerdict({ facts: { ...facts, trainJobs: undefined } })).toEqual({ notes: [], refusals: [] });
  });

  it("notes each required context the members will carry", () => {
    expect(trainSplitVerdict({ facts: { ...facts, trainJobs: ["build"] } })).toEqual({
      notes: [
        '"dev-gate" is no job of ci.yml at dddddddddd, so the train judges it on each member\'s own head once its run is green',
      ],
      refusals: [],
    });
  });

  it("refuses when the workflow has a job for no required context", () => {
    expect(trainSplitVerdict({ facts: { ...facts, trainJobs: ["lint"] } }).refusals).toEqual([
      "no context main requires is a job of ci.yml at dddddddddd, so no train run could prove the batch green",
    ]);
  });
});
