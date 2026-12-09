/**
 * The `metrics-push` kind's executor: produce the slot day's payload, then submit it through the door.
 *
 * Beside `./rowRunners.ts` rather than in it for the reason `./cardRowRunners.ts` is: everything a kind's
 * executor needs arrives through `RecipeRunDueDeps`, so an executor is a leaf that dispatch can name, and
 * the dispatcher's file stays about dispatch. Its seam differs from the card kinds' — the produce leg writes a
 * FILE rather than a form on stdout — so it is not folded into their runner either.
 *
 * ## The handoff file is runtime, the record is the store's
 *
 * The produce leg writes the payload into the home's RUNTIME handoff directory and the submit leg reads it there.
 * Between the two, this runner reads it back and records it in the store's `recipe-metrics-push` register, which is
 * the durable "what was sent". A payload that will not read back, or a store that refuses the record, stops the
 * firing BEFORE submit: points that reach Datadog with no record of them is the one outcome this order rules out.
 */
import { readFileSync } from "node:fs";

import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import type { RecipeDefinition } from "../../../live/automation/definition.js";
import type { RecipeError } from "../../../live/automation/errors.js";
import {
  metricsPushPayloadPath,
  metricsPushProduceArgv,
  metricsPushSubmitArgv,
  planMetricsPush,
  slotUtcDay,
} from "../../../live/automation/metricsPush.js";
import { RecipeStoreErrors } from "../../../live/automation/storeErrors.js";
import { appendVerbFailureWhy } from "../../../live/automation/verbFailureWhy.js";
import { liveRuntimePaths } from "../../../stateRuntime.js";
import { EXIT_DEFERRED, EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import type { RecipeRunDueDeps, RowOutcome } from "./rowRunners.js";

/** Where a firing's payload is handed between the legs, and how the runner reads it back. */
export interface MetricsPushHandoff {
  /** The handoff file for one firing, or why the home's runtime directory is unavailable. */
  readonly pathFor: (request: {
    readonly home: string;
    readonly recipeId: string;
    readonly slotIso: string;
  }) => Result<string, string>;
  /** The payload the produce leg wrote, parsed, or why it would not read back. */
  readonly read: (request: { readonly path: string }) => Result<unknown, RecipeError>;
}

/**
 * The real handoff: the home's runtime directory, read off disk.
 *
 * @returns the production handoff seams
 */
export function productionMetricsPushHandoff(): MetricsPushHandoff {
  return {
    pathFor: ({ home, recipeId, slotIso }) =>
      liveRuntimePaths({ home })
        .map((paths) => metricsPushPayloadPath({ handoffDir: paths.metricsPushHandoffDir, recipeId, slotIso }))
        .mapErr((problem) => problem.message),
    read: ({ path }) => {
      try {
        return ok(safeJsonParse({ label: "metrics-push payload", text: readFileSync(path, "utf8") }));
      } catch (cause) {
        return err(RecipeStoreErrors.metricsPushPayloadUnreadable({ detail: errorMessage({ error: cause }), path }));
      }
    },
  };
}

/**
 * The exit code a leg's ending settles the firing with: only a zero retires it.
 *
 * `settleSlot` retires an `EXIT_EXPECTED_EMPTY` (3) exactly as it does a zero, which is right for a verb
 * that looked and found nothing to do. Neither leg here has that ending. `datadog produce` refuses with 3
 * when the producer is undeclared or a secret is absent, and its output contract demands at least one
 * series, so an empty day cannot reach submit; `datadog submit` answers 3 for absent credentials and a door
 * refusal, both of which sent nothing. Carrying a 3 through would stamp a firing whose points never reached
 * Datadog, so it becomes a failure: retried, then dead-lettered where somebody sees it. A deferral (4)
 * passes through, because not-yet is exactly what it says.
 *
 * @param exit the leg's own exit code
 * @returns the code the firing is settled with
 */
export function metricsPushSettleCode({ exit }: { exit: number }): number {
  if (exit === EXIT_OK || exit === EXIT_DEFERRED) {
    return exit;
  }
  return EXIT_ERROR;
}

/**
 * Run one `metrics-push` row: produce the slot day's payload, then submit it through the door.
 *
 * The third two-leg kind, and deliberately not folded into the two card kinds' runners for the reason
 * their own comments give. What differs here is the seam: the produce leg writes a FILE rather than a form
 * on stdout, because its output may be thousands of series and the door already reads a path, so both legs go
 * through `deps.runVerbKeepingDiagnostics` and only a leg's stderr tail is kept, so a failed leg's line says why.
 *
 * `--dry-run` RUNS the produce leg for real — the producer's own reads, like a digest's read — and stops
 * at `datadog submit --dry-run`, which prints the UTC days and counts it would have stamped. A dry run is
 * never stamped: `ran` stays false, so the row is still due and a real tick will send it.
 *
 * @param definition the due row
 * @param deps the injected edges
 * @param dryRun whether to withhold the submission at the wire
 * @param home the state home this tick is running over
 * @param base the shared not-yet-run outcome fields
 * @param slotIso the firing this run covers — the UTC day it stamps
 * @returns what happened, ready to print
 */
export async function runMetricsPushRow({
  definition,
  deps,
  dryRun,
  home,
  base,
  slotIso,
}: {
  definition: RecipeDefinition;
  deps: RecipeRunDueDeps;
  dryRun: boolean;
  home: string;
  base: Omit<RowOutcome, "line">;
  slotIso: string;
}): Promise<RowOutcome> {
  const plan = planMetricsPush({ definition });
  if (plan.isErr()) {
    return { ...base, failed: true, line: `recipe ${definition.recipeId} · REFUSED · ${plan.error.message}` };
  }
  const day = slotUtcDay({ slotIso });
  const produce = `datadog produce --producer ${plan.value.producer} --day ${day}`;
  const legs = `${produce} → datadog submit --allow-late`;
  const payloadPath = deps.metricsPushHandoff.pathFor({ home, recipeId: definition.recipeId, slotIso });
  if (payloadPath.isErr()) {
    return {
      ...base,
      failed: true,
      line: `recipe ${definition.recipeId} · REFUSED · ${payloadPath.error} · nothing was produced or submitted`,
    };
  }
  const produced = await deps.runVerbKeepingDiagnostics(
    metricsPushProduceArgv({ home, payloadPath: payloadPath.value, plan: plan.value, slotIso }),
  );
  if (produced.exitCode !== EXIT_OK) {
    return produceFailedOutcome({ base, produce, produced, recipeId: definition.recipeId });
  }
  if (!dryRun) {
    const recorded = await recordPayload({ day, deps, home, path: payloadPath.value, recipeId: definition.recipeId });
    if (recorded.isErr()) {
      return {
        ...base,
        exitCode: EXIT_ERROR,
        failed: true,
        line: `recipe ${definition.recipeId} · NOT RECORDED · ${produce} · ${recorded.error.message} · nothing was submitted`,
        ran: true,
      };
    }
  }
  const submitted = await deps.runVerbKeepingDiagnostics(
    metricsPushSubmitArgv({ dryRun, home, payloadPath: payloadPath.value }),
  );
  return submittedOutcome({ base, dryRun, legs, recipeId: definition.recipeId, submitted });
}

/**
 * The outcome a failed produce leg settles a row with. PURE. Nothing reached submit, so the line says so, and
 * the produce leg's own stderr tail names why.
 *
 * @param produce the produce leg as the line names it
 * @param produced the produce leg's exit and its stderr tail
 * @returns the outcome, settled through {@link metricsPushSettleCode}
 */
function produceFailedOutcome({
  base,
  produce,
  produced,
  recipeId,
}: {
  base: Omit<RowOutcome, "line">;
  produce: string;
  produced: { readonly exitCode: number; readonly diagnostics: string };
  recipeId: string;
}): RowOutcome {
  return {
    ...base,
    exitCode: metricsPushSettleCode({ exit: produced.exitCode }),
    failed: true,
    line: appendVerbFailureWhy({
      diagnostics: produced.diagnostics,
      line: `recipe ${recipeId} · PRODUCE FAILED · ${produce} · exit ${String(produced.exitCode)} · nothing was submitted`,
    }),
    ran: true,
  };
}

/**
 * Read the produced payload back and record it in the store, before anything is submitted.
 *
 * @param path the handoff file the produce leg wrote
 * @param day the UTC day the firing covers, half the record's key
 * @returns nothing once recorded, or why it was not
 */
async function recordPayload({
  day,
  deps,
  home,
  path,
  recipeId,
}: {
  day: string;
  deps: RecipeRunDueDeps;
  home: string;
  path: string;
  recipeId: string;
}): Promise<Result<void, RecipeError>> {
  const payload = deps.metricsPushHandoff.read({ path });
  if (payload.isErr()) {
    return err(payload.error);
  }
  return deps.recipe.metricsPush.record({ home, payload: payload.value, recipeId, utcDay: day });
}

/**
 * The outcome the submit leg's ending settles a row with. PURE. Only the SUBMIT leg's own stderr can name why
 * it failed; the produce leg's progress is never its cause, and a submit that worked is never annotated.
 *
 * @param legs both legs as the line names them
 * @param submitted the submit leg's exit and its stderr tail
 * @returns the outcome — never stamped on a dry run, settled through {@link metricsPushSettleCode} on a real one
 */
function submittedOutcome({
  base,
  dryRun,
  legs,
  recipeId,
  submitted,
}: {
  base: Omit<RowOutcome, "line">;
  dryRun: boolean;
  legs: string;
  recipeId: string;
  submitted: { readonly exitCode: number; readonly diagnostics: string };
}): RowOutcome {
  const failed = submitted.exitCode !== EXIT_OK;
  const said = ({ line }: { line: string }): string =>
    failed ? appendVerbFailureWhy({ diagnostics: submitted.diagnostics, line }) : line;
  if (dryRun) {
    return {
      ...base,
      failed,
      line: said({
        line: `recipe ${recipeId} · would submit · ${legs} --dry-run · exit ${String(submitted.exitCode)}`,
      }),
    };
  }
  return {
    ...base,
    exitCode: metricsPushSettleCode({ exit: submitted.exitCode }),
    failed,
    line: said({ line: `recipe ${recipeId} · ran · ${legs} · exit ${String(submitted.exitCode)}` }),
    ran: true,
  };
}
