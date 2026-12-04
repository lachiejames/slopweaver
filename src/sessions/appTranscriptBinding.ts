/**
 * Whether an app seat's transcript binding should be written, and the exact line when it should. Pure: the folded
 * session ledger and the ids the seat just proved through `session.origin` in, one decision out. The effectful half is
 * `../cli/commands/handover/appTranscriptBinding.ts`; what a binding is, and why it rides a `noted` line, is
 * {@link AppTranscriptBinding} in `./session.ts`.
 */
import type { AppHarnessVendor } from "../sessionHarness/wireBasics.js";
import type { SessionEvent, SessionItem } from "./session.js";

/** The fixed note a binding line carries: no anchor, so an older checkout that reads it as a plain note learns nothing false. */
export const APP_TRANSCRIPT_BINDING_NOTE = "app-confirmed vendor transcript binding";

/** What binding one app seat's transcript comes to. */
export type AppTranscriptBindingPlan =
  /** The row is unbound: append exactly this line. */
  | { readonly kind: "append"; readonly event: Extract<SessionEvent, { readonly kind: "noted" }> }
  /** The row already names this very transcript: nothing to write. */
  | { readonly kind: "already-bound" }
  /** The row names a different transcript; the first binding wins, so nothing is written and the difference is said. */
  | { readonly kind: "conflict"; readonly recordedVendor: AppHarnessVendor; readonly recordedTranscriptId: string }
  /** No open app row carries this app session id, so there is nothing to bind. */
  | { readonly kind: "no-open-row" };

/**
 * Decide one app seat's binding: the newest OPEN app row whose own harness id is `appSessionId` is the row, and the
 * line is written under that row's own key, never an assumed slug.
 *
 * @param items the folded ledger, newest row first, as `foldSessions` returns it
 * @param appSessionId the app's id for the seat, the one `session.origin` vouched for
 * @param vendor whose session the seat runs
 * @param transcriptId the vendor session id the seat claimed and the app confirmed
 * @param tsIso the instant to stamp an appended line with
 * @returns the line to append, or why none is
 */
export function appTranscriptBindingPlan({
  items,
  appSessionId,
  vendor,
  transcriptId,
  tsIso,
}: {
  items: readonly SessionItem[];
  appSessionId: string;
  vendor: AppHarnessVendor;
  transcriptId: string;
  tsIso: string;
}): AppTranscriptBindingPlan {
  const row = items.find((item) => item.status === "open" && item.harness === "app" && item.sessionId === appSessionId);
  if (row === undefined) {
    return { kind: "no-open-row" };
  }
  if (row.transcriptId !== undefined) {
    if (row.transcriptId === transcriptId && row.transcriptVendor === vendor) {
      return { kind: "already-bound" };
    }
    return {
      kind: "conflict",
      recordedTranscriptId: row.transcriptId,
      // A fold sets the vendor beside the transcript every time, so a bound row always carries one.
      recordedVendor: row.transcriptVendor!,
    };
  }
  return {
    event: {
      appTranscriptBinding: { sessionId: appSessionId, transcriptId, vendor },
      kind: "noted",
      note: APP_TRANSCRIPT_BINDING_NOTE,
      sessionKey: row.sessionKey,
      tsIso,
    },
    kind: "append",
  };
}
