/**
 * `slopweaver automation propagate` — read, seat and close the ONE judgement pass every successful corpus resync
 * joins.
 *
 * The resync does the joining and, when no pass is open, the seating (`./propagateRun.ts`, `./propagateSeat.ts`). This verb is the
 * seated session's half: `--status` says which syncs the pass covers and what each already re-derived, and
 * `--done --batch <id> --through-revision <n>` confirms the pass through the revision it READ, so a sync that joined while it
 * worked is never acknowledged by a snapshot that did not see it. `--seat` opens the session by hand, for a
 * resync that ran outside a visible session or against another home.
 */
import { slopweaverHome } from "../../../homeDir.js";
import { safeJsonStringify } from "../../../lib/safeJson.js";
import { recipeStorePorts } from "../../../live/automation/ports.js";
import {
  completeThrough,
  type PropagationBatch,
  type PropagationRecord,
  pendingSyncs,
} from "../../../live/resync/propagationBatch.js";
import type { HarnessName } from "../../../sessionHarness/harnessChoice.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_DEFERRED, EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { RECIPE_PROPAGATE_USAGE } from "./core.js";
import { recipeCommandErrorLines } from "./errors.js";
import { parseRecipePropagateArgs } from "./propagateArgs.js";
import { type CorpusPropagationDeps, productionCorpusPropagationDeps, surfaceLine } from "./propagateRun.js";
import { passHarnessOf, seatIfNeeded } from "./propagateSeat.js";

/** Where the flag tail starts: past the runtime, the script, the `recipe` noun and the `propagate` verb. */
const VERB_ARG_OFFSET = 4;

/** The injected edges: the propagation edges plus a diagnostic channel. */
export interface RecipePropagateDeps {
  readonly propagation: CorpusPropagationDeps;
  readonly writeDiagnostic: (line: string) => void;
}

/**
 * The production edges: the propagation edges over the store the home selects, and stderr.
 *
 * @returns the edges `automation propagate` runs over
 * @internal
 */
export function productionRecipePropagateDeps(): RecipePropagateDeps {
  return {
    propagation: productionCorpusPropagationDeps({ propagation: recipeStorePorts().propagation }),
    writeDiagnostic: (line) => process.stderr.write(`${line}\n`),
  };
}

/**
 * Run the verb.
 *
 * @param argv the whole process argv, as the CLI received it
 * @param deps the injected edges — {@link productionRecipePropagateDeps} in production
 * @returns the process exit code
 */
export async function runRecipePropagate({
  argv,
  deps,
}: {
  readonly argv: readonly string[];
  readonly deps: RecipePropagateDeps;
}): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    deps.propagation.writeOut(RECIPE_PROPAGATE_USAGE);
    return EXIT_OK;
  }
  const options = parseRecipePropagateArgs({ defaultHome: slopweaverHome(), rest });
  if (options.isErr()) {
    recipeCommandErrorLines({ error: options.error }).forEach((line) => {
      deps.writeDiagnostic(line);
    });
    deps.writeDiagnostic(RECIPE_PROPAGATE_USAGE);
    return EXIT_USAGE;
  }
  const { action, home } = options.value;
  if (action.kind === "status") {
    return printStatus({ deps, home, json: action.json });
  }
  const outcome = await deps.propagation.withBatchLock({
    home,
    run: () =>
      action.kind === "done"
        ? confirmPass({ batchId: action.batchId, deps, home, through: action.through })
        : seatPass({ deps, harness: action.harness, home }),
  });
  if (outcome.isErr()) {
    deps.writeDiagnostic(`automation propagate: the batch lock was not taken — ${outcome.error}`);
    return EXIT_ERROR;
  }
  const [first, ...lines] = outcome.value;
  lines.forEach((line) => {
    deps.propagation.writeOut(line);
  });
  return exitOfLead({ lead: first });
}

/** The first line of a locked run carries its exit code, so the lock's report type stays a plain line list. */
const LEAD_EXIT: Readonly<Record<string, number>> = {
  deferred: EXIT_DEFERRED,
  empty: EXIT_EXPECTED_EMPTY,
  error: EXIT_ERROR,
  ok: EXIT_OK,
};

/**
 * The exit code a locked run's lead line names.
 *
 * @param lead the first line, one of {@link LEAD_EXIT}'s keys
 * @returns the exit code
 */
function exitOfLead({ lead }: { readonly lead: string | undefined }): number {
  if (lead === undefined) {
    return EXIT_ERROR;
  }
  const code = LEAD_EXIT[lead];
  if (code === undefined) {
    return EXIT_ERROR;
  }
  return code;
}

/**
 * Confirm the open pass through one revision, retiring it when nothing is left pending. Holds the batch lock.
 *
 * @param home the state home
 * @param batchId the batch the pass read
 * @param through the revision the pass read
 * @param deps the injected edges, whose propagation registers are read and written
 * @returns the lead line, then the lines to print
 */
async function confirmPass({
  home,
  batchId,
  through,
  deps,
}: {
  readonly home: string;
  readonly batchId: string;
  readonly through: number;
  readonly deps: RecipePropagateDeps;
}): Promise<string[]> {
  const port = deps.propagation.propagation;
  const active = await port.readActiveBatch({ home });
  if (active.isErr()) {
    return ["error", active.error.message];
  }
  if (active.value === undefined) {
    return ["empty", "automation propagate · no pass is open, so there is nothing to confirm"];
  }
  const completed = completeThrough({ batch: active.value.batch, batchId, through });
  if (completed.isErr()) {
    return ["error", completed.error.message];
  }
  const { batch, remaining } = completed.value;
  if (remaining.length === 0) {
    const retiredAtIso = deps.propagation.now();
    const retired = await port.retireActiveBatch({
      batch,
      expectedRevision: active.value.revision,
      home,
      retiredAtIso,
    });
    if (retired.isErr()) {
      return ["error", retired.error.message];
    }
    return [
      "ok",
      `automation propagate · ${batch.seat.slug} confirmed through revision ${String(through)}, nothing pending — retired at ${retiredAtIso}`,
    ];
  }
  const saved = await port.writeActiveBatch({ batch, expectedRevision: active.value.revision, home });
  if (saved.isErr()) {
    return ["error", saved.error.message];
  }
  return [
    "ok",
    `automation propagate · ${batch.seat.slug} confirmed through revision ${String(through)}, but ${String(remaining.length)} sync(s) joined after it — read \`automation propagate --status\` and cover them too`,
    ...remaining.map((sync) => `  r${String(sync.revision)} ${sync.recipeId} synced ${sync.syncFinishedAtIso}`),
  ];
}

/**
 * Open the pass's session by hand. Holds the batch lock.
 *
 * @param home the state home
 * @param deps the injected edges
 * @returns the lead line, then the lines to print
 */
async function seatPass({
  home,
  harness,
  deps,
}: {
  readonly home: string;
  readonly harness: HarnessName | undefined;
  readonly deps: RecipePropagateDeps;
}): Promise<string[]> {
  const port = deps.propagation.propagation;
  const active = await port.readActiveBatch({ home });
  if (active.isErr()) {
    return ["error", active.error.message];
  }
  if (active.value === undefined) {
    return ["empty", "automation propagate · no pass is open, so there is nothing to seat"];
  }
  const report = await seatIfNeeded({
    batch: active.value.batch,
    deps: deps.propagation,
    harness: passHarnessOf({ batch: active.value.batch, named: harness }),
    home,
    nowIso: deps.propagation.now(),
    propagation: port,
    revision: active.value.revision,
  });
  const reported = report.lines.map((line) => `automation propagate · ${line}`);
  // A spawn the fleet-wide backoff deferred is NOT YET, whether or not its marker saved: the batch stays unseated
  // and the next attempt seats it.
  if (report.deferred) {
    return ["deferred", ...reported];
  }
  // The batch as written after the attempt is the verdict, never the wording of the lines reporting it.
  const after = await port.readActiveBatch({ home });
  const seated = after.isOk() && after.value !== undefined && after.value.batch.seat.seatedAtIso !== null;
  if (seated) {
    return ["ok", ...reported];
  }
  return ["error", ...reported];
}

/**
 * Print the open pass, read-only.
 *
 * @param home the state home
 * @param json whether to emit one document instead of lines
 * @param deps the injected edges
 * @returns the exit code — 3 when no pass is open
 */
async function printStatus({
  home,
  json,
  deps,
}: {
  readonly home: string;
  readonly json: boolean;
  readonly deps: RecipePropagateDeps;
}): Promise<number> {
  const port = deps.propagation.propagation;
  const active = await port.readActiveBatch({ home });
  if (active.isErr()) {
    deps.writeDiagnostic(active.error.message);
    return EXIT_ERROR;
  }
  if (active.value === undefined) {
    if (json) {
      deps.propagation.writeOut(safeJsonStringify({ label: "propagate status", value: { batch: null, records: [] } }));
    } else {
      deps.propagation.writeOut("automation propagate · no pass is open");
    }
    return EXIT_EXPECTED_EMPTY;
  }
  const { batch } = active.value;
  const records: PropagationRecord[] = [];
  for (const sync of batch.covered) {
    const read = await port.readRecord({ home, propagationId: sync.propagationId });
    if (read.isErr()) {
      deps.writeDiagnostic(read.error.message);
      continue;
    }
    if (read.value === undefined) {
      deps.writeDiagnostic(`the propagation record ${sync.propagationId} is not in the store`);
      continue;
    }
    records.push(read.value);
  }
  if (json) {
    deps.propagation.writeOut(safeJsonStringify({ label: "propagate status", value: { batch, records } }));
    return EXIT_OK;
  }
  statusLines({ batch, records }).forEach((line) => {
    deps.propagation.writeOut(line);
  });
  return EXIT_OK;
}

/**
 * The open pass as lines: its seat, its revision, and each covered sync with what it re-derived.
 *
 * @param batch the open batch
 * @param records the covered syncs' records that could be read
 * @returns the lines
 */
export function statusLines({
  batch,
  records,
}: {
  readonly batch: PropagationBatch;
  readonly records: readonly PropagationRecord[];
}): readonly string[] {
  let seat = `seated ${String(batch.seat.seatedAtIso)}`;
  if (batch.seat.seatedAtIso === null) {
    seat = batch.seat.lastProblem === null ? "NOT seated" : `NOT seated (${batch.seat.lastProblem})`;
  }
  const pending = pendingSyncs({ batch });
  const lines = [
    `automation propagate · pass ${batch.seat.slug} · revision ${String(batch.revision)}, confirmed through ${String(batch.doneThrough)} · ${seat}`,
    `  ${String(pending.length)} sync(s) pending — confirm with \`slopweaver automation propagate --done --batch ${batch.batchId} --through-revision ${String(batch.revision)}\``,
  ];
  for (const sync of pending) {
    lines.push(`  r${String(sync.revision)} ${sync.recipeId} · synced ${sync.syncFinishedAtIso}`);
    const record = records.find((candidate) => candidate.propagationId === sync.propagationId);
    if (record === undefined) {
      lines.push("    its propagation record could not be read");
      continue;
    }
    record.surfaces.forEach((outcome) => {
      lines.push(`    ${surfaceLine({ outcome })}`);
    });
  }
  return lines;
}

export const recipePropagateCommand = defineCommand({
  run: (argv) => runRecipePropagate({ argv, deps: productionRecipePropagateDeps() }),
});
