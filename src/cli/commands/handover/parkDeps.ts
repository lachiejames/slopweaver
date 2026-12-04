/**
 * The effects `handover park` (`./parkRun.ts`) runs on, and their production values: the caller's environment, both
 * harnesses' openers (`./parkSeatHost.ts`), the GitHub reads its own-landing refusal takes and the monitor's channels.
 * A test passes its own, so a seat parks on a fake harness in a throwaway home.
 *
 * cmux's opener lives here rather than beside the app's (`./parkAppSeat.ts`) because it is only wiring: the seat is
 * chosen and judged off its terminal screen by `./parkChooseSeat.ts` and closed with its worktree residue reaped by
 * `./parkCloseSeat.ts`, all over ONE cmux connection opened and closed around the park.
 */
import { withCmuxSessionHost } from "../../../sessionHarness/cmuxHost.js";
import { type MonitorDeps, productionMonitorDeps } from "../monitor/deps.js";
import { openAppParkHost } from "./parkAppSeat.js";
import { chooseSeat, judgeSeat } from "./parkChooseSeat.js";
import { closeSeat } from "./parkCloseSeat.js";
import { type ParkOwnLandingDeps, productionParkOwnLandingDeps } from "./parkOwnLanding.js";
import type { AppParkHostOpener, CmuxParkHostOpener } from "./parkSeatHost.js";

/** The effects a park runs on — the environment, both harnesses' openers, the GitHub reads and the monitor's channels. */
export interface HandoverParkDeps {
  /** The caller's environment: which session it runs in, on either harness. */
  readonly env: NodeJS.ProcessEnv;
  readonly openAppHost: AppParkHostOpener;
  readonly openCmuxHost: CmuxParkHostOpener;
  readonly ownLandingDeps: (options: { home: string }) => ParkOwnLandingDeps;
  readonly monitorDeps: () => MonitorDeps;
}

/** cmux for one park. `callerSessionId` is the caller's own `CMUX_WORKSPACE_ID`, which tells a seat parking itself. */
const openCmuxParkHost: CmuxParkHostOpener = async ({ callerSessionId, body }) =>
  withCmuxSessionHost({
    body: async ({ harness, host: client }) =>
      body({
        host: {
          choose: async ({ plan, requested, runningSeatHatchOpen }) =>
            chooseSeat({ callerWorkspaceId: callerSessionId, client, plan, requested, runningSeatHatchOpen }),
          close: async ({ forced, home, seat }) =>
            closeSeat({ callerWorkspaceId: callerSessionId, client, forced, harness, home, seat }),
          judge: async ({ plan, runningSeatHatchOpen, seat }) =>
            judgeSeat({ callerWorkspaceId: callerSessionId, client, plan, runningSeatHatchOpen, seat }),
        },
      }),
  });

/**
 * The production effects: the process environment, the installed app's socket and cmux's.
 *
 * @returns the deps `handover park` runs on outside a test
 */
export function productionHandoverParkDeps(): HandoverParkDeps {
  return {
    env: process.env,
    monitorDeps: productionMonitorDeps,
    openAppHost: openAppParkHost,
    openCmuxHost: openCmuxParkHost,
    ownLandingDeps: productionParkOwnLandingDeps,
  };
}
