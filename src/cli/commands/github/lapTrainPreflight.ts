/**
 * How `slopweaver github lap --train` divides the contexts its base requires before anything is published, as pure
 * functions: the preflight's notes and refusals over the split (`trainSplitVerdict`), and the split the train itself
 * runs on, refusing one that would leave its run nothing to judge (`trainSplit`). The split's own rule is
 * `./lapTrainSplit.ts`'s.
 */

import { err, ok, type Result } from "../../../lib/result.js";
import type { LapBatch } from "./lapBatchPhases.js";
import { TRAIN_WORKFLOW } from "./lapTrainCore.js";
import { type LapTrainError, LapTrainErrors } from "./lapTrainErrors.js";
import { splitRequiredContexts, type TrainContextSplit } from "./lapTrainSplit.js";

/**
 * A train's half of the preflight: a note per required context its workflow has no job for, which the train judges
 * on each member's own head, and a refusal when the workflow has a job for none of them, so no run could prove the
 * batch green. Empty for a lap run here.
 *
 * @param facts the preflight's facts: the workflow's jobs for a train, else `undefined`, and the base's required set
 * @returns the train's notes and refusals, each a complete sentence
 */
export function trainSplitVerdict({
  facts,
}: {
  facts: {
    readonly trainJobs: readonly string[] | undefined;
    readonly required: readonly { readonly context: string }[];
    readonly baseRef: string;
    readonly headSha: string;
  };
}): { readonly notes: readonly string[]; readonly refusals: readonly string[] } {
  if (facts.trainJobs === undefined) {
    return { notes: [], refusals: [] };
  }
  const head = facts.headSha.slice(0, 10);
  const required = facts.required.map(({ context }) => context);
  const { onRun, perMember } = splitRequiredContexts({ jobs: facts.trainJobs, required });
  const refusals =
    required.length > 0 && onRun.length === 0
      ? [
          `no context ${facts.baseRef} requires is a job of ${TRAIN_WORKFLOW} at ${head}, so no train run could prove the batch green`,
        ]
      : [];
  return {
    notes: perMember.map(
      (context) =>
        `"${context}" is no job of ${TRAIN_WORKFLOW} at ${head}, so the train judges it on each member's own head once its run is green`,
    ),
    refusals,
  };
}

/**
 * Split the contexts the base requires by whether the workflow the preflight read at the tested commit has a job of
 * that name, refusing an empty set, a batch the preflight read no workflow for, and a split leaving the run nothing
 * to judge.
 *
 * @param required every context the base requires, as just read
 * @returns the split with the whole set beside it, or why no run could prove the batch green
 */
export function trainSplit({
  batch,
  required,
}: {
  batch: LapBatch;
  required: readonly string[];
}): Result<TrainContextSplit & { readonly all: readonly string[] }, LapTrainError> {
  if (required.length === 0) {
    return err(LapTrainErrors.nothingRequired({ baseRef: batch.baseRef }));
  }
  if (batch.trainJobs === undefined) {
    return err(LapTrainErrors.workflowUnread({ tested: batch.tested }));
  }
  const split = splitRequiredContexts({ jobs: batch.trainJobs, required });
  if (split.onRun.length === 0) {
    return err(LapTrainErrors.nothingOnRun({ baseRef: batch.baseRef, tested: batch.tested }));
  }
  return ok({ ...split, all: required });
}
