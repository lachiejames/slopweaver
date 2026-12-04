/**
 * Whether a supervisor chair on one host could ever take the supervisor pin, asked BEFORE that chair is opened. Both
 * callers that seat a chair with no model deciding — a Recovery press (`../fleet/recoveryPass.ts`) and the control
 * plane's chair hand-off (`../cli/commands/supervisor/chairHandOffBegin.ts`) — ask this one predicate.
 *
 * The one host that never can is an app-hosted Codex session. `cmux takeover`'s gate (a) wants a witnessed
 * `ScheduleWakeup` from the app picture or the transcript (`./takeoverSeat.ts`'s `appSweepGateOutcome`); a Codex
 * chair's transcript leg is unread, so only cmux's hook-event leg could witness it
 * (`../cli/commands/cmux/takeoverTranscript.ts`), and the app has no such leg. So a Recovery chair seated on an
 * app-hosted Codex plan has its takeover refused on gate (a), and the chair stays down until the owner looks.
 *
 * A cmux-hosted Codex chair is not refused here: its hook-event leg exists, and banning Codex everywhere would close
 * a host this evidence says nothing about.
 */
import type { HarnessName } from "../sessionHarness/harnessName.js";

/** The vendor a chair would boot on. */
export type ChairHostVendor = "claude" | "codex";

/**
 * Why an app-hosted Codex chair cannot take the pin, in the words a refusal or a pass result quotes. Short on
 * purpose: a pass result bounds a reason at `RECOVERY_REASON_MAX` after the down chair's own reason, and a longer
 * line lost its point to the cut.
 */
export const APP_CODEX_CHAIR_REASON = "an app-hosted Codex chair can never take the pin (no witness for its wake-up)";

/**
 * Whether a chair on this harness and vendor could take the supervisor pin.
 *
 * @param harness where the chair would open
 * @param vendor the plan's vendor
 * @returns false only for an app-hosted Codex chair
 */
export function chairHostCanTakePin({ harness, vendor }: { harness: HarnessName; vendor: ChairHostVendor }): boolean {
  return !(harness === "app" && vendor === "codex");
}
