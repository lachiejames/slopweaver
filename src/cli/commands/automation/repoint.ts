/**
 * `slopweaver automation repoint <recipeId> [--dry-run] [--json]` — correct ONE own-repository row the store holds as
 * REPOSITORY DRIFT, in place: its one `--repo` moves to the declared repository and every other field stays. What it
 * writes, and why never a removal, is `../../../live/automation/standingRowRepositoryRepoint.ts`'s header.
 *
 * ## The order of the two writes is `register-standing`'s
 *
 * Under the definition hold lock, the new address is recorded in the own-repository history FIRST and the row written
 * SECOND, as `./registerStandingPass.ts` does, so a crash between them leaves an address the next pass still
 * recognises, never a row whose provenance is forgotten. The earlier slug is never recorded: no pass wrote it.
 *
 * ## Never taken over from a live holder
 *
 * The lock waits on a live holder however old, as `./retire.ts`'s does: a `register-standing` pass paused past the
 * default staleness still holds what it read, and would write over the repoint. The reverse is not in this verb's
 * gift — that pass keeps the default staleness, so it may take the lock from a repoint paused past it — so each write
 * asks the handle whether this run's token still stands, and stops if not. A dry run takes no lock at all,
 * because taking one is a write; it is a preview of the store as it stood, and a real run plans again under the lock.
 */
import { errorMessage } from "#lib/errorMessage.js";
import { logger } from "#lib/logger.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse, safeJsonStringify } from "#lib/safeJson.js";
import { slopweaverHome } from "../../../homeDir.js";
import { declaredStandingRows } from "../../../live/automation/declaredStandingRows.js";
import type { RecipeDefinitionPort } from "../../../live/automation/definitionPort.js";
import { loadRecipeDefinitions } from "../../../live/automation/definitionStore.js";
import { RECIPE_DEFINITION_HOLDS_LOCK_KEY } from "../../../live/automation/failureHoldStore.js";
import { ownRepositoryStateOf, ownRepositoryUnresolvedLine } from "../../../live/automation/ownRepository.js";
import { type OwnRepositoryPort, recordOwnRepository } from "../../../live/automation/ownRepositoryStore.js";
import { type RecipeStorePorts, recipeStorePorts } from "../../../live/automation/ports.js";
import { planRepoint, type RepointPlan, repointLine } from "../../../live/automation/standingRowRepositoryRepoint.js";
import { acquireWaitingLock } from "../../../live/automation/waitingLock.js";
import { originSlugOf } from "../../../live/checkout/checkoutForRepo.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { recipeCommandErrorLines } from "./errors.js";
import { parseRepointArgs, type RepointOptions } from "./repointArgs.js";
import { type RepointRunError, RepointRunErrors } from "./repointRunErrors.js";
import { RECIPE_REPOINT_USAGE } from "./repointUsage.js";
import { recipeTreeEscape } from "./retireHomeCheck.js";

/** Where the flag tail starts: past the runtime, the script, the `automation` noun and the `repoint` verb. */
const VERB_ARG_OFFSET = 4;

/** The injected edges, so the verb is tested over a real temporary home with plain fakes. */
export interface RepointDeps {
  readonly now: () => string;
  /** One declared checkout's own `origin` slug — `originSlugOf`, a git read, in production. */
  readonly originOf: (args: { cwd: string }) => string | undefined;
  readonly writeOut: (line: string) => void;
  readonly writeDiagnostic: (line: string) => void;
  /** Every recipe register's port — `recipeStorePorts()` in production, one in-memory bundle per unit test. */
  readonly recipe: RecipeStorePorts;
}

/**
 * The real edges.
 *
 * @returns the production dependencies
 * @internal
 */
export function productionRepointDeps(): RepointDeps {
  return {
    now: () => new Date().toISOString(),
    originOf: originSlugOf,
    recipe: recipeStorePorts(),
    writeDiagnostic: (line) => process.stderr.write(`${line}\n`),
    writeOut: (line) => {
      logger.out({ line });
    },
  };
}

/** A plan, and the revision of the row it was planned from — the one its write is pinned to. */
interface PlannedRepoint {
  readonly plan: RepointPlan;
  /** `undefined` when no row stood at the key — a plan the planner refuses, so never written. */
  readonly revision: number | undefined;
}

/** Compose the declaration, read the store and plan the repoint — the whole read half, run under the lock for a write. */
async function planIn({
  deps,
  options,
}: {
  readonly deps: RepointDeps;
  readonly options: RepointOptions;
}): Promise<Result<PlannedRepoint, RepointRunError>> {
  const declared = await declaredStandingRows({ home: options.home, originOf: deps.originOf, recipe: deps.recipe });
  if (declared.isErr()) {
    return err(RepointRunErrors.declarationUnreadable({ cause: declared.error.message }));
  }
  const state = ownRepositoryStateOf({ ownRepository: declared.value.ownRepository });
  if (state.kind === "unresolved") {
    return err(RepointRunErrors.ownRepositoryUnresolved({ line: ownRepositoryUnresolvedLine({ state }) }));
  }
  const definitions = deps.recipe.definitions;
  const roster = await loadRecipeDefinitions({ board: null, definitions, home: options.home });
  if (roster.isErr()) {
    return err(RepointRunErrors.definitionsUnlisted({ cause: roster.error.message }));
  }
  const stored = await definitions.get({ home: options.home, recipeId: options.recipeId });
  if (stored.isErr()) {
    return err(RepointRunErrors.definitionsUnlisted({ cause: stored.error.message }));
  }
  return planRepoint({
    declared: declared.value.ownRepositoryRows,
    definitionFiles: roster.value.definitionFiles,
    definitions: roster.value.definitions,
    // The stored document as JSON text: the planner reads the row exactly as stored, key order and all.
    rawText:
      stored.value === undefined
        ? ""
        : safeJsonStringify({ label: "automation repoint", value: stored.value.document }),
    recipeId: options.recipeId,
  })
    .map((plan) => ({ plan, revision: stored.value?.revision }))
    .mapErr((refusal) => RepointRunErrors.planRefused({ refusal }));
}

/**
 * Record the new address, then write the row — each step only while this run's own token still stands in the lock.
 * A live holder older than another pass's staleness can be taken over (a `register-standing` pass keeps the default),
 * so the takeover is detected here rather than written through.
 *
 * @param stillHeld the lock handle's own check that this run's token still stands
 * @param ownRepositories the own-repository history's port
 * @param definitions the definitions register's port, the row written by one compare-and-set
 * @param revision the revision the plan read the row at
 * @returns nothing on a write, or why the store was left as it stood
 * @internal
 */
export async function writePlan({
  home,
  plan,
  stillHeld,
  ownRepositories,
  definitions,
  revision,
}: {
  readonly home: string;
  readonly plan: RepointPlan;
  readonly stillHeld: () => boolean;
  readonly ownRepositories: OwnRepositoryPort;
  readonly definitions: RecipeDefinitionPort;
  readonly revision: number | undefined;
}): Promise<Result<void, RepointRunError>> {
  if (!stillHeld()) {
    return err(RepointRunErrors.lockLostBeforeHistory());
  }
  const recorded = await recordOwnRepository({ home, ownRepositories, repository: plan.afterRepository });
  if (recorded.isErr()) {
    return err(RepointRunErrors.historyUnwritten({ cause: recorded.error.message }));
  }
  if (!stillHeld()) {
    return err(RepointRunErrors.lockLostBeforeRow({ repository: plan.afterRepository }));
  }
  const unwritten = ({ cause }: { cause: string }): RepointRunError =>
    RepointRunErrors.rowUnwritten({ cause, file: plan.file, repository: plan.afterRepository });
  if (revision === undefined) {
    return err(unwritten({ cause: "no row stood at that key when the plan read it" }));
  }
  let document: unknown;
  try {
    document = safeJsonParse({ label: "automation repoint", text: plan.contents });
  } catch (cause) {
    return err(unwritten({ cause: errorMessage({ error: cause }) }));
  }
  const written = await definitions.replace({ document, expectedRevision: revision, home, recipeId: plan.recipeId });
  if (written.isErr()) {
    return err(unwritten({ cause: written.error.message }));
  }
  return ok(undefined);
}

/** Say what moved, as a line or one JSON object. */
function report({
  deps,
  options,
  plan,
}: {
  readonly deps: RepointDeps;
  readonly options: RepointOptions;
  readonly plan: RepointPlan;
}): void {
  if (options.json) {
    const { afterRepository, beforeRepository, file, recipeId } = plan;
    const value = { afterRepository, beforeRepository, dryRun: options.dryRun, file, recipeId };
    deps.writeOut(safeJsonStringify({ label: "automation repoint", value }));
    return;
  }
  deps.writeOut(repointLine({ dryRun: options.dryRun, plan }));
}

/**
 * Report a repoint already written. The row and the history are on disk by now, so a report that cannot print (stdout
 * closed) is said on stderr and the run still exits 0: an exit 1 would tell the caller the store stood unchanged.
 */
function reportWritten({
  deps,
  options,
  plan,
}: {
  readonly deps: RepointDeps;
  readonly options: RepointOptions;
  readonly plan: RepointPlan;
}): number {
  try {
    report({ deps, options, plan });
  } catch (cause) {
    try {
      deps.writeDiagnostic(
        `${repointLine({ dryRun: false, plan })} — the report did not print on stdout (${errorMessage({ error: cause })})`,
      );
    } catch {
      // Both channels are closed. The write stands, so the exit code is the one thing left to say it.
    }
  }
  return EXIT_OK;
}

/**
 * Repoint one drifted own-repository row, or preview it.
 *
 * @param deps the injected edges
 * @param options the resolved invocation
 * @returns the process exit code
 */
export async function repointAutomation({
  deps,
  options,
}: {
  readonly deps: RepointDeps;
  readonly options: RepointOptions;
}): Promise<number> {
  const fail = ({ line }: { readonly line: string }): number => {
    deps.writeDiagnostic(`automation repoint · ${line}`);
    return EXIT_ERROR;
  };
  const escape = recipeTreeEscape({ home: options.home });
  if (escape !== null) {
    return fail({ line: escape });
  }
  if (options.dryRun) {
    const plan = await planIn({ deps, options });
    if (plan.isErr()) {
      return fail({ line: plan.error.message });
    }
    report({ deps, options, plan: plan.value.plan });
    return EXIT_OK;
  }
  const lock = acquireWaitingLock({
    home: options.home,
    key: RECIPE_DEFINITION_HOLDS_LOCK_KEY,
    nowIso: deps.now(),
    staleAfterMs: Number.POSITIVE_INFINITY,
  });
  if (lock.isErr()) {
    return fail({ line: `the definition hold lock is busy, nothing changed: ${lock.error}` });
  }
  try {
    const plan = await planIn({ deps, options });
    if (plan.isErr()) {
      return fail({ line: plan.error.message });
    }
    const written = await writePlan({
      definitions: deps.recipe.definitions,
      home: options.home,
      ownRepositories: deps.recipe.ownRepositories,
      plan: plan.value.plan,
      revision: plan.value.revision,
      stillHeld: lock.value.stillHeld,
    });
    if (written.isErr()) {
      return fail({ line: written.error.message });
    }
    return reportWritten({ deps, options, plan: plan.value.plan });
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
export async function runRecipeRepoint({
  argv,
  deps = productionRepointDeps(),
}: {
  readonly argv: readonly string[];
  readonly deps?: RepointDeps;
}): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    deps.writeOut(RECIPE_REPOINT_USAGE);
    return EXIT_OK;
  }
  const options = parseRepointArgs({ defaultHome: slopweaverHome(), rest });
  if (options.isErr()) {
    recipeCommandErrorLines({ error: options.error }).forEach((line) => {
      deps.writeDiagnostic(line);
    });
    deps.writeDiagnostic(RECIPE_REPOINT_USAGE);
    return EXIT_USAGE;
  }
  return repointAutomation({ deps, options: options.value });
}

export const recipeRepointCommand = defineCommand({
  run: (argv) => runRecipeRepoint({ argv }),
});
