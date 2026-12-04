/**
 * `handover park`'s desktop-app half (`./parkSeatHost.ts`): a seat the app hosts, chosen off the app's own session
 * list, judged by the app's word on its lifecycle, and closed through the app — never through cmux, whose control
 * socket answers only a process cmux started, so an app-hosted seat asking it is refused before anything is written.
 *
 * - **Vouch** first: a caller claiming an app session has the app confirm it (`verifyAppSessionOrigin`) before any seat
 *   counts as its own, since its own seat skips the mid-turn refusal. A claim the app refuses ends the park unwritten.
 * - **Choose** by the same rule as cmux (`../../../handover/parkPolicy.ts`'s `selectParkWorkspace`), over the app's
 *   sessions as cmux rows: `--workspace` among the run's seats, else the one session standing in the run's tree.
 * - **Judge** off one fresh read of the app's list, so the verdict and the tail the journal keeps come from the same
 *   look. The caller's OWN seat passes: it is running this command. A foreign seat the app reads `running` or
 *   `starting` is mid-turn, refused behind the park hatch; one it reads `failed` or gone is no seat to park, refused
 *   before the journal, since a close that can only answer not-found would leave a park naming a seat nobody closed.
 *   There is no screen: the journal's `screenTail` keeps what the agent last said (`lastAgentText`).
 * - **Close** through the recorder and the open-pull-request guard, as cmux's close does: forced for the caller's own
 *   seat or a hatch-forced one, otherwise the app harness's bounded park, which closes only on two idle looks. No
 *   worktree residue is reaped: the app ends an app session's whole process group itself, as `cmux close --harness app`
 *   already relies on.
 *
 * Residue, stated: the app's `state` moves only on a turn the app itself submitted, so a foreign seat woken another way
 * (a background task finishing) can read `idle` while it runs tool calls; the bounded park's two looks share that
 * blind spot with `session close-done`. And there is no queued-line read: the app's protocol carries no composer, so a
 * message the app holds for a seat parking itself is closed with it.
 */
import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { ParkSeatErrors, parkCloseMode, selectParkWorkspace } from "../../../handover/parkPolicy.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { appSessionHarnessOver, readAppSessions, WATCH_LIST_TIMEOUT_MS } from "../../../sessionHarness/appHarness.js";
import { appLifecycleOf } from "../../../sessionHarness/appLifecycle.js";
import { type AppSessionClaim, verifyAppSessionOrigin } from "../../../sessionHarness/appSessionOrigin.js";
import { APP_SOCKET_ROOT, type AppTransport, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { cmuxWorkspaceFromSession, sessionFromCmux } from "../../../sessionHarness/cmuxSession.js";
import { guardedSessionHarness } from "../../../sessionHarness/openPullRequestGuard.js";
import { recordingSessionHarness } from "../../../sessionHarness/recordingHarness.js";
import type { SessionHarness } from "../../../sessionHarness/sessionHarness.js";
import { sessionLedgerDeps } from "../../../sessionHarness/sessionLedger.js";
import type { ChosenSeat } from "./parkChooseSeat.js";
import type { ParkFailure } from "./parkFailure.js";
import type { AppParkHostOpener, ParkBody, Parked, ParkSeatHost } from "./parkSeatHost.js";

/**
 * Judge an app seat from one fresh read of the app's list: the lifecycle that decides it, and the agent's last words
 * the journal keeps.
 *
 * @param callerAppSessionId the app session the verb runs in, when it runs in one — that seat is parking itself
 * @param runningSeatHatchOpen asked only once a foreign seat reads mid-turn: whether the park hatch overrides it
 * @param transport the request channel to the app
 * @returns the seat with its tail, or why it may not be parked now
 */
async function judgeAppSeat({
  callerAppSessionId,
  runningSeatHatchOpen,
  seat,
  transport,
}: {
  callerAppSessionId: string | undefined;
  runningSeatHatchOpen: () => boolean;
  seat: CmuxWorkspaceSummary;
  transport: AppTransport;
}): Promise<Result<ChosenSeat, ParkFailure>> {
  const sessions = await readAppSessions({ timeoutMs: WATCH_LIST_TIMEOUT_MS, transport });
  if (sessions.isErr()) {
    return err({ error: sessions.error, harness: "app", journalled: false, kind: "host" });
  }
  const lifecycle = appLifecycleOf({ sessionId: seat.workspaceId, snapshots: sessions.value });
  if (lifecycle === "failed" || lifecycle === "absent") {
    return err({
      error: ParkSeatErrors.notFound({ detail: `the desktop app reads ${seat.workspaceRef} ${lifecycle}` }),
      kind: "seat",
    });
  }
  const own = seat.workspaceId === callerAppSessionId;
  const midTurn = !own && (lifecycle === "running" || lifecycle === "starting");
  if (midTurn && !runningSeatHatchOpen()) {
    return err({
      kind: "mid-turn",
      shows: `a ${lifecycle} turn, as the desktop app reads it`,
      workspaceRef: seat.workspaceRef,
    });
  }
  const snapshot = sessions.value.find((candidate) => candidate.sessionId === seat.workspaceId);
  let screen = "";
  if (snapshot?.lastAgentText !== undefined) {
    screen = snapshot.lastAgentText;
  }
  return ok({ forced: midTurn, screen, seat });
}

/**
 * Close an app seat the journal already names parked, through the recorder (which closes its ledger row — before the
 * close for the caller's own seat, which does not outlive it) and the open-pull-request guard.
 *
 * @param callerAppSessionId the app session the verb runs in, when it runs in one
 * @param forced whether only the hatch let the seat through
 * @param harness the app harness the close goes through
 * @param home the state home whose session ledger records the close
 * @returns no residue lines, or the failure the close met — journalled either way
 */
async function closeAppSeat({
  callerAppSessionId,
  forced,
  harness,
  home,
  seat,
}: {
  callerAppSessionId: string | undefined;
  forced: boolean;
  harness: SessionHarness;
  home: string;
  seat: CmuxWorkspaceSummary;
}): Promise<Result<readonly string[], ParkFailure>> {
  const guarded = guardedSessionHarness({
    harness: recordingSessionHarness({
      callerSessionId: callerAppSessionId,
      harness,
      ledger: sessionLedgerDeps({ home }),
    }),
    home,
  });
  const parked = await guarded.park({
    mode: parkCloseMode({ hatchForced: forced, own: seat.workspaceId === callerAppSessionId }),
    target: { session: sessionFromCmux({ workspace: seat }) },
  });
  if (parked.isErr()) {
    return err({ error: parked.error, harness: "app", journalled: true, kind: "host" });
  }
  if (parked.value.kind === "held") {
    const { detail, reason, session } = parked.value;
    return err({
      journalled: true,
      kind: "held",
      verdict: reason,
      workspaceRef: session.handle,
      ...(detail === undefined ? {} : { detail }),
    });
  }
  return ok([]);
}

/**
 * The app's half of a park over one transport, for a caller whose own session the app has already vouched for.
 *
 * @param callerAppSessionId the app session the verb runs in, verified by the app — never the environment's bare word
 * @param transport the request channel — the app's socket in production, a plain fake in a test
 * @param pause the wait between a bounded park's two looks, when a test passes none
 * @returns the host
 */
function appParkHost({
  callerAppSessionId,
  transport,
  pause,
}: {
  callerAppSessionId: string | undefined;
  transport: AppTransport;
  pause?: () => Promise<void>;
}): ParkSeatHost {
  const harness = appSessionHarnessOver({ transport, ...(pause === undefined ? {} : { pause }) });
  const judge: ParkSeatHost["judge"] = async ({ runningSeatHatchOpen, seat }) =>
    judgeAppSeat({ callerAppSessionId, runningSeatHatchOpen, seat, transport });
  return {
    choose: async ({ plan, requested, runningSeatHatchOpen }) => {
      const sessions = await harness.list();
      if (sessions.isErr()) {
        return err({ error: sessions.error, harness: "app", journalled: false, kind: "host" });
      }
      const target = selectParkWorkspace({
        callerWorkspaceId: callerAppSessionId,
        requested,
        workspaces: sessions.value.map((session) => cmuxWorkspaceFromSession({ session })),
        writerWorktree: plan.runTree,
      });
      if (target.isErr()) {
        return err({ error: target.error, kind: "seat" });
      }
      return judge({ plan, runningSeatHatchOpen, seat: target.value });
    },
    close: async ({ forced, home, seat }) => closeAppSeat({ callerAppSessionId, forced, harness, home, seat }),
    judge,
  };
}

/**
 * Open the app for one park over `transport`. A caller claiming an app session has the app vouch for it first
 * (`verifyAppSessionOrigin`), because a seat counted as the caller's own skips the mid-turn refusal and closes with
 * force: an environment naming another session's id would otherwise close that session mid-turn. A claim the app will
 * not vouch for refuses the park before anything is listed, written or closed.
 *
 * @param callerClaim what the caller's environment claims of its own app session, unverified
 * @param transport the request channel — the app's socket in production, a plain fake in a test
 * @param pause the wait between a bounded park's two looks, when a test passes none
 * @param body the park's choose, journal and close
 * @returns whatever the body returned, or the app's refusal of the claim
 */
export async function openAppParkHostOver({
  body,
  callerClaim,
  pause,
  transport,
}: {
  body: ParkBody;
  callerClaim: AppSessionClaim | undefined;
  pause?: () => Promise<void>;
  transport: AppTransport;
}): Promise<Result<Parked, ParkFailure>> {
  let callerAppSessionId: string | undefined;
  if (callerClaim !== undefined) {
    const vouched = await verifyAppSessionOrigin({ claim: callerClaim, transport });
    if (vouched.isErr()) {
      return err({ error: vouched.error, harness: "app", journalled: false, kind: "host" });
    }
    callerAppSessionId = callerClaim.appSessionId;
  }
  return body({ host: appParkHost({ callerAppSessionId, transport, ...(pause === undefined ? {} : { pause }) }) });
}

/**
 * Open the installed app for one park, over its socket.
 *
 * @returns whatever the park's body returned, or the app's refusal of the caller's claim
 */
export const openAppParkHost: AppParkHostOpener = async ({ body, callerClaim }) =>
  openAppParkHostOver({ body, callerClaim, transport: socketAppTransport({ root: APP_SOCKET_ROOT }) });
