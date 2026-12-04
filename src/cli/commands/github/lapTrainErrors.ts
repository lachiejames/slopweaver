/**
 * Why `slopweaver github lap --train` cannot split the contexts its base requires between its run and its members:
 * the train workflow could not be read as a job list, or the split would leave the run nothing to judge. Every
 * variant refuses before anything is published.
 */

import { TRAIN_WORKFLOW } from "./lapTrainCore.js";

/** Every reason a train refuses to split its base's required contexts, each refusing before anything is published. */
export type LapTrainError =
  /** The train workflow at the tested commit is not YAML. */
  | { readonly code: "WORKFLOW_UNPARSEABLE"; readonly message: string; readonly path: string }
  /** The train workflow at the tested commit parses, but carries no `jobs` map. */
  | { readonly code: "WORKFLOW_WITHOUT_JOBS"; readonly message: string; readonly path: string }
  /** The base requires no context at all, so no run could prove anything green. */
  | { readonly code: "NOTHING_REQUIRED"; readonly message: string; readonly baseRef: string }
  /** The preflight read no train workflow for this batch, so the required set cannot be split. */
  | { readonly code: "WORKFLOW_UNREAD"; readonly message: string; readonly tested: string }
  /** No context the base requires is a job of the train workflow, so the run would judge nothing. */
  | { readonly code: "NOTHING_ON_RUN"; readonly message: string; readonly baseRef: string; readonly tested: string };

/** One variant of {@link LapTrainError} by its code. */
type Variant<C extends LapTrainError["code"]> = Extract<LapTrainError, { readonly code: C }>;

/** The one way a {@link LapTrainError} is built, so every message is worded in one place. */
export const LapTrainErrors = {
  nothingOnRun: ({ baseRef, tested }: { baseRef: string; tested: string }): Variant<"NOTHING_ON_RUN"> => ({
    baseRef,
    code: "NOTHING_ON_RUN",
    message: `no context ${baseRef} requires is a job of ${TRAIN_WORKFLOW} at ${tested.slice(0, 10)}, so no run could prove it green`,
    tested,
  }),
  nothingRequired: ({ baseRef }: { baseRef: string }): Variant<"NOTHING_REQUIRED"> => ({
    baseRef,
    code: "NOTHING_REQUIRED",
    message: `${baseRef} requires no context, so no run could prove it green`,
  }),
  workflowUnparseable: ({ path, cause }: { path: string; cause: unknown }): Variant<"WORKFLOW_UNPARSEABLE"> => ({
    code: "WORKFLOW_UNPARSEABLE",
    message: `${path} does not parse as YAML: ${String(cause)}`,
    path,
  }),
  workflowUnread: ({ tested }: { tested: string }): Variant<"WORKFLOW_UNREAD"> => ({
    code: "WORKFLOW_UNREAD",
    message: `the preflight read no ${TRAIN_WORKFLOW} at ${tested.slice(0, 10)}, so no context can be split`,
    tested,
  }),
  workflowWithoutJobs: ({ path }: { path: string }): Variant<"WORKFLOW_WITHOUT_JOBS"> => ({
    code: "WORKFLOW_WITHOUT_JOBS",
    message: `${path} has no jobs map`,
    path,
  }),
} as const;
