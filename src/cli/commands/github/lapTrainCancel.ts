/**
 * Cancelling the run a red or overdue train gave up on, so it stops spending hosted minutes on a result nothing will
 * read. The train's red always stands: every line here is said BESIDE it, never in place of it, and a cancel that is
 * refused, fails or cannot be read back is said plainly rather than hidden.
 *
 * GitHub answers a cancel with 202 and stops the run asynchronously, so its answer proves only that the request was
 * accepted. What proves the run stopped is a later read finding it `completed`, whatever its conclusion: a run that
 * finished on its own between the verdict and the cancel has stopped spending too.
 */

import type { Result } from "../../../lib/result.js";
import { nextChecksPollDelayMs } from "../../../live/github/checks.js";
import type { GithubTrainApi } from "../../../outbound/github/lapTrainApi.js";
import type { GithubLapDeps } from "./lapDeps.js";

/**
 * How long a cancelled run is read back before the train says it may still be running. A bound, not a measurement:
 * no cancel has been timed on this repository yet, and the train's lock is held for the whole wait. Each wait is cut to
 * what is left of it, so the bound is exceeded only by the one read that lands on it.
 */
export const TRAIN_CANCEL_READBACK_MS = 5 * 60_000;

/** The run status GitHub reports once a run has stopped, cancelled or otherwise. */
const COMPLETED = "completed";

/**
 * Cancel the dispatched run when it is still going, through the door, and read it back until it has stopped.
 *
 * @param at the repository and the dispatched run's id
 * @param htmlUrl the run's address, carried on every line a reader acts on
 * @param cancelThroughDoor the cancel write, already wrapped in the train's door request
 * @returns the lines to say beside the train's red: empty when the run had already completed, else whether it was
 *   cancelled, and if not, why not
 */
export async function cancelUnfinishedRun({
  deps,
  api,
  at,
  htmlUrl,
  cancelThroughDoor,
}: {
  deps: Pick<GithubLapDeps, "now" | "wait">;
  api: Pick<GithubTrainApi, "run">;
  at: { readonly owner: string; readonly repo: string; readonly runId: number };
  htmlUrl: string;
  cancelThroughDoor: () => Promise<Result<void>>;
}): Promise<readonly string[]> {
  const before = await api.run(at);
  if (before.isErr()) {
    return [
      `whether the run is still going could not be read (${before.error.message}), so it was not cancelled; check ${htmlUrl}`,
    ];
  }
  if (before.value.status === COMPLETED) {
    return [];
  }
  const cancelled = await cancelThroughDoor();
  if (cancelled.isErr()) {
    return cancelled.error.map(
      (line) => `the run was not cancelled and may still spend hosted minutes — ${line} (${htmlUrl})`,
    );
  }
  const startedMs = deps.now().getTime();
  for (let attempt = 0; ; attempt += 1) {
    const after = await api.run(at);
    if (after.isErr()) {
      return [`the run was asked to cancel, but reading it back failed (${after.error.message}); check ${htmlUrl}`];
    }
    if (after.value.status === COMPLETED) {
      return [`the run was cancelled, so it spends no more hosted minutes (${htmlUrl})`];
    }
    const leftMs = TRAIN_CANCEL_READBACK_MS - (deps.now().getTime() - startedMs);
    if (leftMs <= 0) {
      const minutes = String(TRAIN_CANCEL_READBACK_MS / 60_000);
      return [
        `the run was asked to cancel but was still ${String(after.value.status)} after ${minutes} minutes, so it may still spend hosted minutes; check ${htmlUrl}`,
      ];
    }
    // Capped at what is left, so the last read lands at the bound rather than one whole backoff past it.
    await deps.wait({ ms: Math.min(nextChecksPollDelayMs({ attempt }), leftMs) });
  }
}
