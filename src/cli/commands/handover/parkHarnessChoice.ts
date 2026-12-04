/**
 * Which harness `handover park` closes a run's seat through, decided before either is opened. The seat is the RUN's,
 * not whichever host the caller happens to sit in, so the session ledger's newest row for the slug decides: `app` when
 * it records the desktop app, `cmux` when it records cmux or predates the field. Only a run with NO row asks the caller:
 * an app-hosted caller is then parking its own app seat, anything else is cmux, as every seat was before the app.
 *
 * This is the rule `handover wake` reseats by (`recordedHarnessForSlug`), so a seat parks and wakes on one harness.
 *
 * Nothing falls back. A ledger that will not read, a line that may be the slug's, or a caller's app claim that will not
 * stand — read only where its answer is used, so never for a run recorded on cmux — refuses before either harness is
 * opened. A failure on the chosen harness never tries the other one: the two place a session in different places on
 * the owner's screen, so a close aimed at the wrong inventory is the defect. The app claim travels UNVERIFIED from here;
 * the app's half asks the app to vouch for it before it may mark any seat as the caller's own (`./parkAppSeat.ts`).
 */
import { err, ok, type Result } from "../../../lib/result.js";
import { type AppSessionClaim, appSessionClaim } from "../../../sessionHarness/appSessionOrigin.js";
import type { HarnessName } from "../../../sessionHarness/harnessName.js";
import { foldSessions, type SessionItem } from "../../../sessions/session.js";
import { recordedHarnessIfAny } from "../../../sessions/sessionRow.js";
import { readSessionLogTextChecked } from "../../../sessions/sessionStore.js";
import { slugLedgerEvents } from "../../../sessions/slugLedger.js";
import { detectSupervisorSession } from "../../../supervisor/session.js";

/**
 * The harness a park goes through, with what the caller says of its own session there — how a seat parking itself is
 * told: its `CMUX_WORKSPACE_ID` on cmux, its app claim on the app, still to be vouched for by the app.
 */
export type ParkHarness =
  | { readonly harness: "cmux"; readonly callerSessionId: string | undefined }
  | { readonly harness: "app"; readonly callerClaim: AppSessionClaim | undefined };

/**
 * The harness from the folded ledger and the caller's app session. Pure.
 *
 * @param callerAppSessionId the app session the caller runs in, when its claim stood
 * @param items the folded session ledger, newest row first
 * @param slug the run being parked
 * @returns the harness the run's seat is on
 */
export function parkHarnessChoice({
  callerAppSessionId,
  items,
  slug,
}: {
  callerAppSessionId: string | undefined;
  items: readonly SessionItem[];
  slug: string;
}): HarnessName {
  const recorded = recordedHarnessIfAny({ items, slug });
  if (recorded !== undefined) {
    return recorded;
  }
  if (callerAppSessionId !== undefined) {
    return "app";
  }
  return "cmux";
}

/**
 * The harness a park goes through, read off the session ledger under `home` and the caller's environment, with what
 * the caller says of its own session there: its app claim on the app, `CMUX_WORKSPACE_ID` on cmux.
 *
 * @param env the caller's environment
 * @param home the state home whose session ledger is read
 * @param slug the run being parked
 * @returns the harness and the caller's word on its session there, or why it cannot be known — nothing opened either way
 */
export function readParkHarness({
  env,
  home,
  slug,
}: {
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  slug: string;
}): Result<ParkHarness> {
  return readSessionLogTextChecked({ home })
    .andThen((text) => slugLedgerEvents({ question: `which harness ${slug}'s seat is on`, slug, text }))
    .andThen((events): Result<ParkHarness> => {
      const items = foldSessions({ events });
      const cmux: ParkHarness = { callerSessionId: env["CMUX_WORKSPACE_ID"], harness: "cmux" };
      // A run whose ledger records cmux goes through cmux whatever the caller's environment claims: the app claim is
      // read only when its answer is used — the recorded app seat's own-seat test, or a run with no row at all.
      if (recordedHarnessIfAny({ items, slug }) === "cmux") {
        return ok(cmux);
      }
      const claim = appSessionClaim({ detection: detectSupervisorSession({ env }), env });
      if (claim.isErr()) {
        return err([claim.error.message]);
      }
      const callerClaim = claim.value;
      if (parkHarnessChoice({ callerAppSessionId: callerClaim?.appSessionId, items, slug }) === "app") {
        return ok({ callerClaim, harness: "app" });
      }
      return ok(cmux);
    });
}
