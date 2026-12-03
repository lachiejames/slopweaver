/**
 * Which of a base's required contexts `slopweaver github lap --train` judges on its dispatched run, and which on each
 * member's own head, as pure functions.
 *
 * ## Why the required set is split, and by what
 *
 * A base can require a context the train's workflow never produces: `main` requires `dev-gate`, which a pull
 * request's own description workflow runs, so a run dispatched on `train/<sha>` has no such job and can never show
 * it. Refusing every train over that leaves the train unusable; dropping the context waves it through. So the set
 * is split by what the workflow DECLARES at the tested commit: a context `ci.yml` has a job for is judged on the
 * run exactly as before, and every other one is judged on each member's own current head, where the workflow that
 * produces it ran. There is no list of names on either side, and no context is skipped: one neither the run nor a
 * member shows is red.
 *
 * ## Why a member's check must be a completed check run that concluded success, read after the run is green
 *
 * The member's check is read once the run is green and before the first merge, so it is as fresh as the landing it
 * permits. It must be a check run, not a commit status any token can post, on exactly the head the chain was built
 * from, and its conclusion must be `SUCCESS`: a skipped or neutral check never ran the gate, and one still running
 * has proved nothing yet, so both are red rather than waited on. A check list cut short could hide a newer run of the
 * same name, so it is red too.
 */
import { parse } from "yaml";

import { isRecord } from "../../../lib/parsers.js";
import { err, ok, type Result } from "../../../lib/result.js";
import type { GithubChecksSnapshot } from "../../../live/github/checks.js";
import { TRAIN_WORKFLOW } from "./lapTrainCore.js";
import { type LapTrainError, LapTrainErrors } from "./lapTrainErrors.js";

/** The path of the workflow a train dispatches, as git names it from the checkout root. */
export const TRAIN_WORKFLOW_PATH = `.github/workflows/${TRAIN_WORKFLOW}`;

/** The conclusion a member's check must carry: the gate ran and passed. */
const MEMBER_CHECK_PASSED = "SUCCESS";

/**
 * The name each job of a workflow reports its check under: its `name` when that is a string, else its key.
 *
 * @param text the workflow file's text at the tested commit
 * @returns every job's check name, in file order, or why the file declares none that could be read
 */
export function workflowJobNames({ text }: { text: string }): Result<readonly string[], LapTrainError> {
  let document: unknown;
  try {
    document = parse(text);
  } catch (error: unknown) {
    return err(LapTrainErrors.workflowUnparseable({ cause: error, path: TRAIN_WORKFLOW_PATH }));
  }
  const jobs = isRecord(document) ? document["jobs"] : undefined;
  if (!isRecord(jobs)) {
    return err(LapTrainErrors.workflowWithoutJobs({ path: TRAIN_WORKFLOW_PATH }));
  }
  return ok(
    Object.entries(jobs).map(([key, job]) => {
      const name = isRecord(job) ? job["name"] : undefined;
      return typeof name === "string" ? name : key;
    }),
  );
}

/** A base's required contexts, split by where the train judges each. */
export interface TrainContextSplit {
  /** The contexts the workflow has a job for, judged on the dispatched run. */
  readonly onRun: readonly string[];
  /** The contexts it has no job for, judged on each member's own head once the run is green. */
  readonly perMember: readonly string[];
}

/**
 * Split the required contexts by whether the train's workflow declares a job of that name at the tested commit.
 *
 * @param required every context the base requires
 * @param jobs every job name the workflow declares at the tested commit
 * @returns the two halves, each in `required` order
 */
export function splitRequiredContexts({
  required,
  jobs,
}: {
  required: readonly string[];
  jobs: readonly string[];
}): TrainContextSplit {
  return {
    onRun: required.filter((context) => jobs.includes(context)),
    perMember: required.filter((context) => !jobs.includes(context)),
  };
}

/** One member's checks as read after the run went green: the snapshot, or why it could not be read. */
type MemberChecksRead =
  | { readonly kind: "read"; readonly snapshot: GithubChecksSnapshot }
  | { readonly kind: "unreadable"; readonly message: string };

/** One member the train would land, and what its head's checks read. */
export interface MemberChecks {
  readonly number: number;
  /** The head the chain was simulated from, which the checks must have been read on. */
  readonly headSha: string;
  readonly read: MemberChecksRead;
}

/** Why one context does not stand on one member's head, or `undefined` when it passed there. */
function memberContextLine({
  context,
  label,
  snapshot,
}: {
  context: string;
  label: string;
  snapshot: GithubChecksSnapshot;
}): string | undefined {
  const named = snapshot.checks.filter((check) => check.name === context);
  const run = named.find((check) => check.kind === "check-run");
  if (run === undefined) {
    return named.length > 0
      ? `${label} carries ${context} only as a commit status, not a check run`
      : `${label} carries no ${context} check and ${TRAIN_WORKFLOW} has no ${context} job, so neither shows it`;
  }
  // The state is read before the conclusion, so the pairing is enforced here: GitHub leaves a conclusion null until
  // the run completes, and the reader carries whatever it was sent, so `SUCCESS` on an unfinished run proves nothing.
  if (run.state === "running" || run.state === "queued") {
    return `${context} is still ${run.state} on ${label}, so it has proved nothing yet`;
  }
  if (run.conclusion === MEMBER_CHECK_PASSED) {
    return undefined;
  }
  if (run.conclusion === undefined) {
    return `${context} completed with no conclusion on ${label}`;
  }
  return `${context} concluded ${run.conclusion.toLowerCase()} on ${label}`;
}

/**
 * Judge every context the workflow cannot show on every member's own head: each must be a check run there that
 * concluded `SUCCESS`, read on exactly the head the chain was simulated from, from a check list read whole.
 *
 * @param contexts the contexts the workflow has no job for
 * @param members every member in landing order, with what its head's checks read
 * @returns one line per reason the train lands nothing, empty when every member shows every context passed
 */
export function memberContextLines({
  contexts,
  members,
}: {
  contexts: readonly string[];
  members: readonly MemberChecks[];
}): readonly string[] {
  if (contexts.length === 0) {
    return [];
  }
  return members.flatMap(({ number, headSha, read }) => {
    const member = `#${String(number)}`;
    if (read.kind === "unreadable") {
      return [`${member}'s checks could not be read, so ${contexts.join(", ")} cannot be shown: ${read.message}`];
    }
    const { snapshot } = read;
    if (snapshot.headSha !== headSha) {
      return [`${member}'s head is now ${snapshot.headSha}, not the ${headSha} the train tested`];
    }
    if (snapshot.truncated) {
      return [`${member}'s check list was cut short, so a newer ${contexts.join(", ")} could be missing from it`];
    }
    const label = `${member}'s head ${headSha.slice(0, 10)}`;
    return contexts.flatMap((context) => {
      const line = memberContextLine({ context, label, snapshot });
      return line === undefined ? [] : [line];
    });
  });
}
