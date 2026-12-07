/**
 * Whether an inventory failure proves no cmux is running — in either shape a cmux inventory fails with: cmux's own
 * `SOCKET_UNAVAILABLE` reason `not-running`, or the harness's `HARNESS_UNAVAILABLE` flagged `notRunning`.
 *
 * The failure stays a failure everywhere. Nothing turns it into an empty list, because "cmux lists nothing" and "cmux
 * did not answer" are different facts: a sweep closes a row an empty list does not name, and a socket that fails to
 * answer while cmux is up would close live seats. A verb that only REPORTS may say there is no cmux session; a verb
 * that ACTS keeps every cmux row as it was (`../cli/commands/session/closeDone.ts`). The one exception is chair
 * recovery, which reads it as the chair absent (`../fleet/recoveryChairReading.ts`): a chair read as unknown starts no
 * successor, and the fleet would sit chairless for as long as cmux stays quit.
 */
import { type CmuxError, isCmuxNotRunning } from "../cmux/errors.js";
import type { SessionHarnessError } from "./errors.js";

/**
 * Whether a cmux inventory failure is the proven absence of any running cmux.
 *
 * @param error what the inventory read failed with, in cmux's shape or the harness's
 * @returns `true` only for `not-running`; every other failure, an access refusal included, is `false`
 */
export function inventoryProvesCmuxNotRunning({ error }: { error: CmuxError | SessionHarnessError }): boolean {
  if (error.code === "HARNESS_UNAVAILABLE") {
    return error.notRunning === true;
  }
  return error.code === "SOCKET_UNAVAILABLE" && isCmuxNotRunning({ error });
}
