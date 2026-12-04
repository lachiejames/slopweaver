/**
 * Removing a train's published branch, `train/<tested>`, and holding that removal where a stop signal can reach it.
 *
 * The branch is deleted only while it still points at the tested commit, through a compare-and-swap, and read back
 * gone; a branch that moved is left standing and named. The removal is registered with the lap's cleanup before the
 * publish is attempted, because a push can land and the read after it fail, and because a stop signal's drain ends in
 * `process.exit`, which never runs the `finally` the train's own flow removes it from. A SIGKILL, which no handler
 * sees, still leaves the branch: that is the residue.
 */

import { errorMessage } from "#lib/errorMessage.js";
import type { Result } from "../../../lib/result.js";
import type { GithubTrainApi } from "../../../outbound/github/lapTrainApi.js";
import type { GithubLapDeps } from "./lapDeps.js";

/**
 * Delete the train branch, but only while it is still at the tested commit, and read it back absent.
 *
 * @param at the repository and the train branch
 * @param tested the full sha the branch was published at, the only tip it is ever deleted from
 * @param deleteThroughDoor the compare-and-swap delete at `tested`, already wrapped in the train's door request
 * @returns one line per reason the branch may survive, empty when it is gone or was never there
 */
export async function removeTrainBranch({
  deps,
  api,
  at,
  tested,
  deleteThroughDoor,
}: {
  deps: Pick<GithubLapDeps, "out">;
  api: Pick<GithubTrainApi, "branchTip">;
  at: { readonly owner: string; readonly repo: string; readonly branch: string };
  tested: string;
  deleteThroughDoor: () => Promise<Result<void>>;
}): Promise<readonly string[]> {
  const { branch } = at;
  const tip = await api.branchTip(at);
  if (tip.isErr()) {
    return [`${branch} could not be read to delete it (${tip.error.message}); delete it once checked`];
  }
  if (tip.value === undefined) {
    return [];
  }
  if (tip.value !== tested) {
    return [`${branch} now points at ${tip.value}, not the tested ${tested}, so it was left standing`];
  }
  const deleted = await deleteThroughDoor();
  if (deleted.isErr()) {
    return deleted.error.map((line) => `${branch} was not deleted — ${line}`);
  }
  const after = await api.branchTip(at);
  if (after.isErr()) {
    return [`${branch} was deleted, but reading it back failed (${after.error.message}); check it is gone`];
  }
  if (after.value !== undefined) {
    return [`${branch} still stands at ${after.value} after its delete`];
  }
  deps.out(`github lap: deleted ${branch}`);
  return [];
}

/**
 * Register a published branch's removal with whatever a stop signal drains, answering the removal the train's own flow
 * runs once its run is judged. Whoever calls first runs it, once.
 *
 * A branch that survives is THROWN inside the registered teardown, because a thrown teardown is how the drain names
 * what it could not remove; the answered function reads the same lines back instead, and never throws.
 *
 * @param branch the published train branch, named on every line
 * @param remove the removal itself, answering one line per reason the branch may survive
 * @returns the removal, answering one line per reason the branch may survive, empty when it is gone
 */
export function holdTrainBranch({
  deps,
  branch,
  remove,
}: {
  deps: Pick<GithubLapDeps, "registerTeardown">;
  branch: string;
  remove: () => Promise<readonly string[]>;
}): () => Promise<readonly string[]> {
  let survives: readonly string[] = [];
  const removeOnce = deps.registerTeardown({
    dispose: async () => {
      survives = await remove();
      if (survives.length > 0) {
        throw new Error(survives.join("; "));
      }
    },
    label: `the train branch ${branch}`,
  });
  return async () => {
    try {
      await removeOnce();
    } catch (error: unknown) {
      if (survives.length === 0) {
        return [`its removal threw before it could say whether ${branch} is gone: ${errorMessage({ error })}`];
      }
    }
    return survives;
  };
}
