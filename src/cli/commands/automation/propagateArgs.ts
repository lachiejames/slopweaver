/**
 * `slopweaver automation propagate`'s own flag tail: exactly one of `--status`, `--done` and `--seat`, and only the
 * flags that mode reads. The verb's body is `./propagate.ts`.
 */
import { err, ok, type Result } from "../../../lib/result.js";
import { type HarnessName, parseHarnessFlag } from "../../../sessionHarness/harnessChoice.js";
import { parseFlags } from "../../parseFlags.js";
import { RECIPE_PROPAGATE_FLAG_SPEC } from "./core.js";
import { type RecipeCommandError, RecipeCommandErrors } from "./errors.js";

/** What one invocation asks for. */
type PropagateAction =
  | { readonly kind: "status"; readonly json: boolean }
  | { readonly kind: "done"; readonly batchId: string; readonly through: number }
  | {
      readonly kind: "seat";
      /** Where the session opens, when the caller named it; unnamed, `passHarnessOf` decides. */
      readonly harness: HarnessName | undefined;
    };

/** The resolved invocation. */
export interface PropagateOptions {
  readonly action: PropagateAction;
  readonly home: string;
}

/** The parsed flag values, as `parseFlags` hands them back. */
type FlagValues = Readonly<Record<string, string | boolean | undefined>>;

/**
 * A flag named beside a mode that does not read it, or undefined when every flag fits the mode.
 *
 * @param mode the one mode the invocation chose
 * @param values the parsed flag values
 * @returns the refusal, or undefined
 */
function misplacedFlag({
  mode,
  values,
}: {
  readonly mode: PropagateAction["kind"];
  readonly values: FlagValues;
}): RecipeCommandError | undefined {
  if (mode !== "status" && values["json"] === true) {
    return RecipeCommandErrors.propagateJsonWithoutStatus();
  }
  const namesDoneFlag = values["through-revision"] !== undefined || values["batch"] !== undefined;
  if (mode !== "done" && namesDoneFlag) {
    return RecipeCommandErrors.propagateRevisionWithoutDone();
  }
  if (mode !== "seat" && values["harness"] !== undefined) {
    return RecipeCommandErrors.propagateHarnessWithoutSeat();
  }
  return undefined;
}

/**
 * `--seat`'s action: the harness the caller named, or none for `passHarnessOf` to decide.
 *
 * @param rawHarness the `--harness` value as parsed
 * @returns the seat action, or why the harness was refused
 */
function seatAction({
  rawHarness,
}: {
  readonly rawHarness: string | boolean | undefined;
}): Result<PropagateAction, RecipeCommandError> {
  if (typeof rawHarness !== "string") {
    return ok({ harness: undefined, kind: "seat" });
  }
  const harness = parseHarnessFlag({ value: rawHarness });
  if (harness.isErr()) {
    return err(RecipeCommandErrors.propagateHarnessInvalid({ got: rawHarness, why: harness.error }));
  }
  return ok({ harness: harness.value, kind: "seat" });
}

/**
 * `--done`'s action: the batch it confirms and the revision it read through.
 *
 * @param values the parsed flag values
 * @returns the done action, or the flag that is missing
 */
function doneAction({ values }: { readonly values: FlagValues }): Result<PropagateAction, RecipeCommandError> {
  const through = values["through-revision"];
  const batchId = values["batch"];
  if (typeof through !== "string" || !/^\d+$/.test(through)) {
    return err(RecipeCommandErrors.propagateRevisionMissing({ got: String(through) }));
  }
  if (typeof batchId !== "string" || batchId === "") {
    return err(RecipeCommandErrors.propagateBatchMissing());
  }
  return ok({ batchId, kind: "done", through: Number(through) });
}

/**
 * Parse this verb's own tail.
 *
 * @param rest the argv tail after `automation propagate`
 * @param defaultHome the home to use when the caller named none
 * @returns the resolved options, or every reason the invocation was rejected
 */
export function parseRecipePropagateArgs({
  rest,
  defaultHome,
}: {
  readonly rest: readonly string[];
  readonly defaultHome: string;
}): Result<PropagateOptions, RecipeCommandError> {
  const parsed = parseFlags({
    args: rest,
    spec: { boolean: [...RECIPE_PROPAGATE_FLAG_SPEC.boolean], string: [...RECIPE_PROPAGATE_FLAG_SPEC.string] },
  });
  if (parsed.isErr()) {
    return err(RecipeCommandErrors.flagsInvalid({ reasons: parsed.error }));
  }
  const values = parsed.value.values;
  const home = typeof values["home"] === "string" ? values["home"] : defaultHome;
  const chosen = (["status", "done", "seat"] as const).filter((name) => values[name] === true);
  const [only] = chosen;
  if (chosen.length !== 1 || only === undefined) {
    return err(RecipeCommandErrors.propagateModeMissing());
  }
  const misplaced = misplacedFlag({ mode: only, values });
  if (misplaced !== undefined) {
    return err(misplaced);
  }
  if (only === "status") {
    return ok({ action: { json: values["json"] === true, kind: "status" }, home });
  }
  const action = only === "seat" ? seatAction({ rawHarness: values["harness"] }) : doneAction({ values });
  return action.map((resolved) => ({ action: resolved, home }));
}
