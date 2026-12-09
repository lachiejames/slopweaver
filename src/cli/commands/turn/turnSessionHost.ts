/**
 * The turn lane's production reach to a session host: open a bot turn's visible session — a `fresh-visible-session`
 * worker (`./dispatchFreshSession.ts`) or the reviewer of its answer (`./reviewOpen.ts`) — on the harness it names,
 * and ask each recorded session's truth of the harness its record names. Closing one is `./sessionClose.ts`.
 *
 * A launch opens through the same recording launcher a handover seat opens through
 * (`../../../sessionHarness/harnessLauncher.ts`), its deps opened and closed around the one launch: a cmux connection
 * holds a live socket AND an event subscription, both of which keep the Node event loop alive, so a verb that forgot
 * to close them would print its answer and then hang forever. A truth check opens its connection per call and the
 * reader that opened it closes it, so a verb holding one keeps no socket alive.
 */
import { realWorkspaceLivenessCheck, type WorkspaceLivenessCheck } from "../../../cmux/liveness.js";
import type { VisibleSessionPlan } from "../../../cmux/plan.js";
import type { Result } from "../../../lib/result.js";
import {
  type FreshSessionLaunched,
  type FreshSessionLaunchFailure,
  launchFreshVisibleSession,
} from "../../../live/turn/freshSession.js";
import {
  truthOfAppLifecycle,
  truthOfWorkspaceLiveness,
  type VisibleSessionTruthCheck,
} from "../../../live/turn/sessionTruth.js";
import type { FreshVisibleSessionRef } from "../../../live/turn/tier.js";
import { readAppLifecycle } from "../../../sessionHarness/appHarness.js";
import type { AppLifecycle } from "../../../sessionHarness/appLifecycle.js";
import { APP_SOCKET_ROOT, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import type { SessionHarnessError } from "../../../sessionHarness/errors.js";
import { recordingLauncherForHarness } from "../../../sessionHarness/harnessLauncher.js";
import type { HarnessName } from "../../../sessionHarness/harnessName.js";
import { closeHarnessSpawnDeps, productionHarnessSpawnDeps } from "../../../sessionHarness/recordedSpawn.js";

/** One app session's lifecycle, read now by the app's own id for it. */
export type AppLifecycleRead = (options: { sessionId: string }) => Promise<Result<AppLifecycle, SessionHarnessError>>;

/**
 * A {@link VisibleSessionTruthCheck} that asks each recorded session of the harness its record names, and only that
 * one: cmux's process-tree liveness for a workspace, the app's lifecycle for an app session. Pure routing over the
 * two readers it is handed.
 *
 * @param cmuxLiveness how a cmux workspace's liveness is read, by its recorded id
 * @param appLifecycle how an app session's lifecycle is read, by its recorded id
 * @returns the check
 */
export function visibleSessionTruthCheckOver({
  cmuxLiveness,
  appLifecycle,
}: {
  cmuxLiveness: WorkspaceLivenessCheck;
  appLifecycle: AppLifecycleRead;
}): VisibleSessionTruthCheck {
  return async ({ session }) => {
    if (session.harness === "app") {
      const lifecycle = await appLifecycle({ sessionId: session.sessionId });
      return truthOfAppLifecycle({ handle: session.handle, lifecycle });
    }
    return truthOfWorkspaceLiveness({ liveness: await cmuxLiveness({ workspaceId: session.sessionId }) });
  };
}

/**
 * The production check, on whichever harness each recorded session names.
 *
 * @returns the check
 */
export function realVisibleSessionTruthCheck(): VisibleSessionTruthCheck {
  return visibleSessionTruthCheckOver({
    appLifecycle: ({ sessionId }) =>
      readAppLifecycle({ sessionId, transport: socketAppTransport({ root: APP_SOCKET_ROOT }) }),
    cmuxLiveness: realWorkspaceLivenessCheck(),
  });
}

/**
 * Open one turn-lane session on `harness`, write the caller's record at the address it was prepared at, then
 * deliver its pickup.
 *
 * @param harness where the session opens
 * @param home the resolved state home the session's ledger row and record go under
 * @param plan the already-decided plan
 * @param launchVerb the verb launching, as a Codex browser-door refusal names it
 * @param beforeDelivery the durable write the session must not be able to outrun
 * @returns the session and its delivery, or the failure and how far the launch got
 */
export async function launchTurnSession({
  harness,
  home,
  plan,
  launchVerb,
  beforeDelivery,
}: {
  harness: HarnessName;
  home: string;
  plan: VisibleSessionPlan;
  launchVerb: string;
  beforeDelivery: (options: { readonly session: FreshVisibleSessionRef }) => Promise<Result<void, string>>;
}): Promise<Result<FreshSessionLaunched, FreshSessionLaunchFailure>> {
  const harnessDeps = productionHarnessSpawnDeps({ harness, options: {} });
  try {
    return await launchFreshVisibleSession({
      beforeDelivery,
      harness,
      launcher: recordingLauncherForHarness({ continuing: undefined, harnessDeps, home, launchVerb }),
      plan,
    });
  } finally {
    closeHarnessSpawnDeps({ harnessDeps });
  }
}
