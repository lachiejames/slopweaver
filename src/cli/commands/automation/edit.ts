/**
 * `slopweaver automation edit <recipeId> [--set <path>=<json>]... [--unset <path>]... [--approve-channel <c> |
 * --revoke-channel <c> | --clear-hold] [--run-slug <s> | --dm-channel <d> --ts <ts>] [--dry-run]` — every edit a hand
 * edit of a retired definition file could make, as a verb over the store's `recipe-definitions` row. What may be
 * edited, and what is routed elsewhere so this verb is never a way round an anchor, is
 * `../../../live/automation/definitionEdit.ts`'s header.
 *
 * ## Order
 *
 * The row is read, the edit planned against its raw document and validated whole, the changed fields PRINTED, and
 * only then written, by ONE compare-and-set on the revision that read returned. A conflict means another write landed
 * first: it is refused, naming that, and never retried, because the edit was judged against a row that no longer
 * stands. A store that does not answer is a refusal too; nothing reads or writes a retired file in its place.
 *
 * A real edit takes the definition hold lock first, as every writer of a hold does (`skills/automation/reference/holds.md`)
 * and as `automation enable` and `automation repoint` do, never taken over from a live holder, and reads the row under
 * it. A dry run takes no lock, because taking one writes lock state into the home: it plans over the store as it stood.
 */
import { logger } from "#lib/logger.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonStringify } from "#lib/safeJson.js";
import { slopweaverHome } from "../../../homeDir.js";
import { type DefinitionEditPlan, planDefinitionEdit } from "../../../live/automation/definitionEdit.js";
import { type RecipeDefinitionPort, recipeDefinitionPort } from "../../../live/automation/definitionPort.js";
import { RECIPE_DEFINITION_HOLDS_LOCK_KEY } from "../../../live/automation/failureHoldStore.js";
import { acquireWaitingLock } from "../../../live/automation/waitingLock.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { type EditOptions, parseEditArgs } from "./editArgs.js";
import { type AutomationEditError, AutomationEditErrors } from "./editErrors.js";
import { RECIPE_EDIT_USAGE } from "./editUsage.js";
import { recipeTreeEscape } from "./retireHomeCheck.js";

/** Where the flag tail starts: past the runtime, the script, the `automation` noun and the `edit` verb. */
const VERB_ARG_OFFSET = 4;

/** Every line this verb prints opens with its name. */
const VERB = "automation edit";

/** The injected edges, so the verb is tested over the in-memory register with plain fakes. */
export interface EditDeps {
  readonly now: () => string;
  readonly writeOut: (line: string) => void;
  readonly writeDiagnostic: (line: string) => void;
  /** The definitions register's port — `recipeDefinitionPort()` in production, an in-memory one per unit test. */
  readonly definitions: RecipeDefinitionPort;
}

/**
 * The real edges.
 *
 * @returns the production dependencies
 * @internal
 */
export function productionEditDeps(): EditDeps {
  return {
    definitions: recipeDefinitionPort(),
    now: () => new Date().toISOString(),
    writeDiagnostic: (line) => process.stderr.write(`${line}\n`),
    writeOut: (line) => {
      logger.out({ line });
    },
  };
}

/** A plan, and the revision of the row it was planned from — the one its write is pinned to. */
interface PlannedEdit {
  readonly plan: DefinitionEditPlan;
  readonly revision: number;
}

/** Read the row and plan the edit against it. */
async function planIn({
  deps,
  options,
}: {
  readonly deps: EditDeps;
  readonly options: EditOptions;
}): Promise<Result<PlannedEdit, AutomationEditError>> {
  const { home, recipeId, edits } = options;
  const stored = await deps.definitions.get({ home, recipeId });
  if (stored.isErr()) {
    return err(AutomationEditErrors.storeUnavailable({ cause: stored.error.message }));
  }
  if (stored.value === undefined) {
    return err(AutomationEditErrors.rowAbsent({ recipeId }));
  }
  const { document, revision } = stored.value;
  return planDefinitionEdit({ document, edits, nowIso: deps.now(), recipeId })
    .map((plan) => ({ plan, revision }))
    .mapErr((refusal) => AutomationEditErrors.planRefused({ refusal }));
}

/** One side of a change as printed: its JSON, or `(absent)`. */
function shown({ value }: { readonly value: unknown }): string {
  return value === undefined ? "(absent)" : safeJsonStringify({ label: VERB, value });
}

/**
 * The lines a plan prints: one per changed field, before and after, or the one line saying the row already reads so.
 *
 * @param recipeId the row
 * @param plan the planned edit
 * @returns the lines, in field order
 */
export function editPlanLines({
  recipeId,
  plan,
}: {
  readonly recipeId: string;
  readonly plan: DefinitionEditPlan;
}): readonly string[] {
  if (plan.changes.length === 0) {
    return [`${VERB} · ${recipeId} · already reads as asked · nothing written`];
  }
  return plan.changes.map(
    (change) =>
      `${VERB} · ${recipeId} · ${change.path}: ${shown({ value: change.before })} → ${shown({ value: change.after })}`,
  );
}

/** Write the plan by one compare-and-set, each store refusal named for what it means. */
async function writePlan({
  deps,
  options,
  planned,
}: {
  readonly deps: EditDeps;
  readonly options: EditOptions;
  readonly planned: PlannedEdit;
}): Promise<Result<number, AutomationEditError>> {
  const { home, recipeId } = options;
  const written = await deps.definitions.replace({
    document: planned.plan.document,
    expectedRevision: planned.revision,
    home,
    recipeId,
  });
  if (written.isOk()) {
    return ok(written.value.revision);
  }
  const { code, message } = written.error;
  if (code === "RECIPE_DEFINITION_REVISION_CONFLICT") {
    return err(AutomationEditErrors.revisionConflict({ recipeId, revision: planned.revision }));
  }
  if (code === "RECIPE_DEFINITIONS_STORE_UNAVAILABLE") {
    return err(AutomationEditErrors.storeUnavailable({ cause: message }));
  }
  return err(AutomationEditErrors.writeFailed({ cause: message }));
}

/** Plan, print, and — unless a dry run or a no-op — write; the caller holds the lock for a write. */
async function editRow({
  deps,
  options,
}: {
  readonly deps: EditDeps;
  readonly options: EditOptions;
}): Promise<Result<void, AutomationEditError>> {
  const planned = await planIn({ deps, options });
  if (planned.isErr()) {
    return err(planned.error);
  }
  const { recipeId } = options;
  for (const line of editPlanLines({ plan: planned.value.plan, recipeId })) {
    deps.writeOut(line);
  }
  if (planned.value.plan.changes.length === 0) {
    return ok(undefined);
  }
  if (options.dryRun) {
    deps.writeOut(`${VERB} · dry run: nothing written`);
    return ok(undefined);
  }
  const written = await writePlan({ deps, options, planned: planned.value });
  if (written.isErr()) {
    return err(written.error);
  }
  deps.writeOut(`${VERB} · EDITED ${recipeId} · revision ${String(planned.value.revision)} → ${String(written.value)}`);
  return ok(undefined);
}

/**
 * Edit one definition row, or preview the edit.
 *
 * @param deps the injected edges
 * @param options the resolved invocation
 * @returns the process exit code
 */
export async function editAutomation({
  deps,
  options,
}: {
  readonly deps: EditDeps;
  readonly options: EditOptions;
}): Promise<number> {
  const fail = ({ error }: { readonly error: AutomationEditError }): number => {
    deps.writeDiagnostic(`${VERB} · ${error.message}`);
    return EXIT_ERROR;
  };
  const escape = recipeTreeEscape({ home: options.home });
  if (escape !== null) {
    deps.writeDiagnostic(`${VERB} · ${escape}`);
    return EXIT_ERROR;
  }
  if (options.dryRun) {
    const previewed = await editRow({ deps, options });
    return previewed.isErr() ? fail({ error: previewed.error }) : EXIT_OK;
  }
  const lock = acquireWaitingLock({
    home: options.home,
    key: RECIPE_DEFINITION_HOLDS_LOCK_KEY,
    nowIso: deps.now(),
    staleAfterMs: Number.POSITIVE_INFINITY,
  });
  if (lock.isErr()) {
    return fail({ error: AutomationEditErrors.lockBusy({ detail: lock.error }) });
  }
  try {
    const edited = await editRow({ deps, options });
    return edited.isErr() ? fail({ error: edited.error }) : EXIT_OK;
  } finally {
    lock.value.release();
  }
}

/**
 * The verb entry point.
 *
 * @param argv the whole process argv
 * @param deps the injected edges; omitted takes the production ones
 * @returns the process exit code
 */
export async function runRecipeEdit({
  argv,
  deps = productionEditDeps(),
}: {
  readonly argv: readonly string[];
  readonly deps?: EditDeps;
}): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    deps.writeOut(RECIPE_EDIT_USAGE);
    return EXIT_OK;
  }
  const options = parseEditArgs({ defaultHome: slopweaverHome(), rest });
  if (options.isErr()) {
    deps.writeDiagnostic(options.error.message);
    deps.writeDiagnostic(RECIPE_EDIT_USAGE);
    return EXIT_USAGE;
  }
  return editAutomation({ deps, options: options.value });
}

export const recipeEditCommand = defineCommand({
  run: (argv) => runRecipeEdit({ argv }),
});
