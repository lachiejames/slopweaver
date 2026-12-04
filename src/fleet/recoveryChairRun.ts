/**
 * The successor doc's run as a Recovery press reads it while it waits for the new chair to take the pin, pure.
 *
 * A Recovery chair whose takeover refuses can record an owner question and sit there, its card still running, while a
 * press reading only the pin waits out its whole deadline. Reading the run beside the pin is what lets the press see a
 * chair that has stopped trying and move to the next plan.
 */
import { type RunEvent, runStateOf } from "../handover/ledger.js";
import type { RecoveryChairRunLook } from "./recoveryChair.js";

/**
 * Read one successor run's journal as a look. Only the current cycle counts, as in the ledger's own fold: a `closed`
 * after the last `started` (or with none) means the row is closed already, so the press writes no second close, while
 * a cycle started again after a close is live. An empty journal is a run not started yet, which the run fold alone
 * would call closed.
 *
 * @param events the run journal's decoded events, oldest first
 * @returns what the run says of the chair
 */
export function recoveryChairRunLookOf({ events }: { events: readonly RunEvent[] }): RecoveryChairRunLook {
  const lastStart = events.findLastIndex((event) => event.kind === "started");
  if (events.slice(lastStart + 1).some((event) => event.kind === "closed")) {
    return { kind: "row-closed" };
  }
  const state = runStateOf({ events });
  if (state.entries === 0) {
    return { kind: "not-started" };
  }
  switch (state.phase) {
    case "open":
      return { kind: "open" };
    case "waiting-on-owner":
      return { kind: "asked-owner" };
    case "closed":
      return { kind: "ended" };
    default: {
      const unreachable: never = state.phase;
      return unreachable;
    }
  }
}
