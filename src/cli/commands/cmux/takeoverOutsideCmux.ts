/**
 * `cmux takeover`'s answer for a cmux record when cmux would not list its workspaces to an app caller. cmux refuses
 * its socket to the process tree the desktop app started, so whether the recorded workspace is gone is asked of the
 * strict inventory and, on that refusal alone, of cmux's AppleScript inventory beside the recorded session's life
 * (`../../../cmux/appleScriptInventory.ts`). `./takeoverHosts.ts` turns the verdict into its gone gate or a refusal.
 */
import {
  type CmuxAppleScriptError,
  type CmuxAppleScriptInventory,
  cmuxRefusedThisProcess,
  cmuxWorkspacePresence,
  readRealCmuxAppleScriptInventory,
  realRecordedSessionLiveness,
} from "../../../cmux/appleScriptInventory.js";
import type { Result } from "../../../lib/result.js";
import type { Measured } from "../../../measurement/status.js";
import type { CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import type { SupervisorPinTarget } from "../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import type { VisibleSupervisorSession } from "../../../supervisor/session.js";
import {
  resolveTakeoverPredecessor,
  type TakeoverCaller,
  TakeoverResolutionErrors,
} from "../../../supervisor/takeoverSeat.js";

/** The two reads an app caller refused cmux's socket makes instead: cmux's AppleScript inventory, and a session's life. */
export interface OutsideCmuxReads {
  readonly readAppleScript: () => Result<CmuxAppleScriptInventory, CmuxAppleScriptError>;
  readonly recordedSessionLive: (options: {
    home: string;
    session: { readonly host: string; readonly id: string };
  }) => Measured<boolean>;
}

/** The real reads: `osascript`, and the live-session registry of every Claude store. */
export const REAL_OUTSIDE_CMUX_READS: OutsideCmuxReads = {
  readAppleScript: readRealCmuxAppleScriptInventory,
  recordedSessionLive: realRecordedSessionLiveness,
};

/** What the outside door found: the chair gone, a refusal to print, or not this case at all. */
export type OutsideCmuxVerdict =
  | { readonly kind: "gone"; readonly target: SupervisorPinTarget; readonly line: string }
  | { readonly kind: "refuse"; readonly line: string }
  | { readonly kind: "not-this-case" };

/**
 * Whether a cmux record's chair is gone, asked past cmux's refusal of an app caller. Gone only on a whole read: the
 * AppleScript inventory omits the workspace AND the recorded session is measured not running. A listed workspace is
 * a live cmux chair, whose move onto an app session is the chair's own `--to`, so it refuses.
 *
 * @param caller where the session taking the seat runs
 * @param client the takeover's cmux connection, asked for its strict inventory
 * @param disposition the supervisor pin record as read
 * @param home the state home whose Claude accounts file names the plans' stores
 * @param outsideCmux the AppleScript and session-liveness reads
 * @param session the session taking the seat
 * @returns gone with its target, a refusal line, or not-this-case when the caller's refusal already stands
 */
export async function outsideCmuxVerdict({
  caller,
  client,
  disposition,
  home,
  outsideCmux,
  session,
}: {
  caller: TakeoverCaller;
  client: Pick<CmuxHostSurface, "listWorkspacesStrict">;
  disposition: SupervisorPinDisposition;
  home: string;
  outsideCmux: OutsideCmuxReads;
  session: VisibleSupervisorSession;
}): Promise<OutsideCmuxVerdict> {
  if (caller.kind !== "app") {
    return { kind: "not-this-case" };
  }
  // With no workspace listed, a cmux record the caller may take over resolves as gone-cmux; every other refusal the
  // record earns is the one the caller already got.
  const choice = resolveTakeoverPredecessor({ caller, disposition, session, workspaces: [] });
  if (choice.isErr() || choice.value.kind !== "gone-cmux") {
    return { kind: "not-this-case" };
  }
  const { pin } = choice.value;
  // Only cmux's refusal of THIS process takes the outside door. A strict read that answers, or fails any other way,
  // keeps the refusal the everyday listing's failure already earned: a transient failure is never a gone chair.
  const strict = await client.listWorkspacesStrict();
  if (!cmuxRefusedThisProcess({ strict })) {
    return { kind: "not-this-case" };
  }
  const presence = cmuxWorkspacePresence({
    readAppleScript: outsideCmux.readAppleScript,
    recordedSessionLive: () => outsideCmux.recordedSessionLive({ home, session: pin.session }),
    strict,
    workspaceId: pin.workspaceId,
  });
  if (presence.kind === "absent") {
    return {
      kind: "gone",
      line: `cmux takeover: cmux lists no workspace ${pin.workspaceRef} and its recorded session no longer runs, so the cmux chair is gone`,
      target: { kind: "cmux", workspaceId: pin.workspaceId, workspaceRef: pin.workspaceRef },
    };
  }
  const why =
    presence.kind === "listed"
      ? "cmux still lists it or its session still runs, so it is a live cmux chair, and its move onto an app session is its own `cmux takeover --to`"
      : presence.why;
  return { kind: "refuse", line: TakeoverResolutionErrors.goneUnconfirmed({ label: pin.workspaceRef, why }).message };
}
