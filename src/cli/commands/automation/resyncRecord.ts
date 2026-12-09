/**
 * What `automation resync` does once a target's steps have run: record the outcome, report it, propagate a recorded
 * corpus sync, and answer the exit code. Split out of `./resync.ts` along that seam — that file parses, gates and
 * runs one target, and this one settles what the run produced.
 */
import { errorMessage } from "../../../lib/errorMessage.js";
import type { RecipeStorePorts } from "../../../live/automation/ports.js";
import { type ResyncAttempt, resyncExitCode } from "../../../live/resync/outcome.js";
import type { runResync } from "../../../live/resync/run.js";
import { type ResyncTarget, resyncTargetLabel } from "../../../live/resync/target.js";
import { EXIT_DEFERRED } from "../../exitCodes.js";
import type { SyncToPropagate } from "./propagateRun.js";
import { deferredWhy } from "./resyncDeferredWhy.js";

/** The edges settling a finished run reads and writes through — a narrowing of the verb's own. */
interface ResyncRecordDeps {
  readonly propagateCorpus: (sync: SyncToPropagate) => Promise<void>;
  readonly writeOut: (line: string) => void;
  readonly writeDiagnostic: (line: string) => void;
  readonly recipe: Pick<RecipeStorePorts, "resyncState">;
}

/**
 * Record one finished resync, report it, propagate a recorded corpus sync, and answer the exit code.
 *
 * A state write that fails is reported and still returns non-zero even on a successful sync, because a resync
 * nothing recorded is one the freshness page cannot see.
 *
 * @param result what the run's steps produced — the state to record and the attempt to report
 * @param expectedRevision the revision the stored record was read at before the steps ran
 * @param target what was resynced
 * @param home the state home the record belongs to
 * @param deps the injected edges
 * @returns the process exit code
 */
export async function recordAndReportResync({
  result,
  expectedRevision,
  target,
  home,
  deps,
}: {
  readonly result: Awaited<ReturnType<typeof runResync>>;
  readonly expectedRevision: number | undefined;
  readonly target: ResyncTarget;
  readonly home: string;
  readonly deps: ResyncRecordDeps;
}): Promise<number> {
  // One write pinned to the revision read before the steps ran, never retried: another process recording this
  // target meanwhile is a conflict, reported, and its record stands.
  const written = await deps.recipe.resyncState.write({ expectedRevision, home, state: result.state });
  if (written.isErr()) {
    deps.writeDiagnostic(`could not record the resync outcome for ${result.state.recipeId}: ${written.error.message}`);
  }
  result.attempt.problems.forEach((problem) => {
    deps.writeDiagnostic(`  ${problem}`);
  });
  deps.writeOut(
    `automation resync · ${resyncTargetLabel({ target })} · ${result.attempt.outcome} · ` +
      `clock ${String(result.attempt.beforeClock)} → ${String(result.attempt.afterClock)}`,
  );
  await propagateRecordedSync({
    deps,
    sync: corpusSyncToPropagate({ attempt: result.attempt, home, recorded: written.isOk(), target }),
  });
  const exitCode = resyncExitCode({ attempt: result.attempt, recorded: written.isOk() });
  if (exitCode === EXIT_DEFERRED) {
    deps.writeOut(`automation resync · ${resyncTargetLabel({ target })} · ${deferredWhy({ attempt: result.attempt })}`);
  }
  return exitCode;
}

/**
 * Every corpus sync ENDS with propagation. It runs only once the verdict is written, and
 * cannot change it — a landing read or a seat that fails is on the propagation record, never a failed sync.
 */
async function propagateRecordedSync({
  deps,
  sync,
}: {
  readonly deps: ResyncRecordDeps;
  readonly sync: ReturnType<typeof corpusSyncToPropagate>;
}): Promise<void> {
  if (sync === null) {
    return;
  }
  try {
    await deps.propagateCorpus(sync);
  } catch (cause) {
    deps.writeDiagnostic(`  propagation · threw, and the sync's own outcome stands: ${errorMessage({ error: cause })}`);
  }
}

/**
 * The sync a finished attempt hands to propagation — only a corpus target, only one that SUCCEEDED, and only
 * once its verdict is RECORDED. An atlas feeds no corpus surface (`docs/propagation-map.md`), a failed sync
 * changed nothing worth a pass, and an unrecorded one exits 1, so a pass seated for it would outrun the
 * resync state every reader trusts.
 *
 * @param attempt the attempt just judged
 * @param target what was resynced
 * @param home the state home it resynced into
 * @param recorded whether the attempt's verdict reached resync-state
 * @returns the sync to propagate, or null when there is none
 */
export function corpusSyncToPropagate({
  attempt,
  target,
  home,
  recorded,
}: {
  readonly attempt: Pick<ResyncAttempt, "outcome" | "recipeId" | "finishedAtIso">;
  readonly target: ResyncTarget;
  readonly home: string;
  readonly recorded: boolean;
}): SyncToPropagate | null {
  if (target.kind !== "corpus" || attempt.outcome !== "succeeded" || !recorded) {
    return null;
  }
  return { home, recipeId: attempt.recipeId, source: target.source, syncFinishedAtIso: attempt.finishedAtIso };
}
