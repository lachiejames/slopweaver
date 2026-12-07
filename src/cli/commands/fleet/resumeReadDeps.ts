/**
 * What `fleet resume --dry-run` reads through, and why it cannot act through it (`./resumeRead.ts`).
 *
 * The pass acts through two values, the cmux client and the reseat deps. The preview is handed both wrapped:
 * {@link inertClient} and {@link inertReseatDeps} answer every ACTION — a line typed, a key pressed, a tab closed,
 * pinned or renamed, a pid stopped, a credential routed, a reseat lock taken, a boot slot awaited, a seat line read —
 * by recording its name in `tripped` and refusing, and pass every read through. The fleet store's port is built over
 * {@link inertFleetSeams}, so a row write — a journal's one-time import included — trips the same way. The verb then prints no preview at all
 * when `tripped` is not empty, so a future code path that reached an action is a loud failure, never a quiet one.
 *
 * Routing a credential is refused on purpose: the production route probes the plans and records what it measured,
 * which is a write. The app's spawn is not wrapped because it is never built: these deps carry the app's lifecycle
 * read and its board, and no `runChild`.
 */
import { err, type Result } from "#lib/result.js";

import { OperationLockAcquireErrors } from "../../../admit/operationLockHeld.js";
import { CmuxErrors } from "../../../cmux/errors.js";
import { FleetErrors, type FleetStoreUnavailableError } from "../../../fleet/errors.js";
import type { FleetPort } from "../../../fleet/port.js";
import type { FleetRows, FleetStoreSeams } from "../../../fleet/storePort.js";
import type { PlanRegisterPort } from "../../../plans/port.js";
import type { CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import { pinnedModelsByWorkspace } from "../../../sessions/reseat.js";
import { ReseatErrors } from "../../../sessions/reseatErrors.js";
import { readSupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { reseatProductionDeps } from "../cmux/reseatEffects.js";
import type { ReseatDeps } from "../cmux/reseatPass.js";
import { appResumeProductionDeps, readLedgerRows } from "./resumeApp.js";
import { chairReoriented, liveRecordFor } from "./resumeEvidence.js";
import { consoleForecast, nowIso } from "./resumePassState.js";
import type { FleetResumeReadDeps } from "./resumeReadSeats.js";

/** What every inert action answers with. */
const INERT = "fleet resume --dry-run acts on nothing";

/**
 * A cmux client whose every action records its name in `tripped` and refuses; its reads are the real client's.
 *
 * @param client the real client
 * @param tripped where each action reached is recorded
 * @returns the client a preview reads through
 */
export function inertClient({ client, tripped }: { client: CmuxHostSurface; tripped: string[] }): CmuxHostSurface {
  const refuse = ({ method }: { method: string }): ReturnType<CmuxHostSurface["sendLine"]> => {
    tripped.push(`cmux ${method}`);
    return Promise.resolve(err(CmuxErrors.callFailed({ cmuxCode: "dry-run", message: INERT, method })));
  };
  return {
    ...client,
    closeWorkspace: () => refuse({ method: "closeWorkspace" }),
    pinWorkspace: () => refuse({ method: "pinWorkspace" }),
    renameWorkspace: () => refuse({ method: "renameWorkspace" }),
    sendLine: () => refuse({ method: "sendLine" }),
    submitComposer: () => refuse({ method: "submitComposer" }),
    unpinWorkspace: () => refuse({ method: "unpinWorkspace" }),
  };
}

/**
 * Reseat deps whose every action records its name in `tripped` and refuses; their reads are `base`'s.
 *
 * @param base the deps whose reads the preview uses
 * @param tripped where each action reached is recorded
 * @returns the deps a preview plans through
 */
export function inertReseatDeps({ base, tripped }: { base: ReseatDeps; tripped: string[] }): ReseatDeps {
  return {
    ...base,
    acquireReseatLock: ({ workspaceId }) => {
      tripped.push(`reseat lock on ${workspaceId}`);
      return err(OperationLockAcquireErrors.refused({ message: INERT }));
    },
    awaitBootSlot: () => {
      tripped.push("boot slot");
      return Promise.resolve();
    },
    dryRun: true,
    routeCredential: () => {
      tripped.push("credential route");
      return Promise.resolve(err(ReseatErrors.storeRefused({ reason: INERT, refusalKind: "configuration" })));
    },
    seatLine: () => {
      tripped.push("seat line");
      return Promise.resolve(INERT);
    },
    stop: ({ pid }) => {
      tripped.push(`stop pid ${String(pid)}`);
      return Promise.resolve(false);
    },
  };
}

/**
 * Fleet store seams whose every row WRITE records its name in `tripped` and refuses; their reads are `base`'s.
 *
 * Reading a journal the store never imported would import its legacy file there and then, which is a write, so a
 * preview over such a home trips here and prints nothing rather than migrating the journal it was asked only to read.
 *
 * @param base the seams whose reads the preview uses
 * @param tripped where each write reached is recorded
 * @returns the seams a preview's fleet port is built over
 */
export function inertFleetSeams({ base, tripped }: { base: FleetStoreSeams; tripped: string[] }): FleetStoreSeams {
  const refuse = ({ doing }: { doing: string }): Promise<Result<never, FleetStoreUnavailableError>> => {
    tripped.push(`fleet store ${doing}`);
    return Promise.resolve(err(FleetErrors.storeUnavailable({ doing, reason: INERT })));
  };
  return {
    ...base,
    connect: async ({ home }) =>
      (await base.connect({ home })).map((rows): FleetRows => ({
        ...rows,
        append: ({ journal }) => refuse({ doing: `append to the ${journal} journal` }),
        clearConfig: () => refuse({ doing: "clear the configuration" }),
        importJournal: ({ journal }) => refuse({ doing: `import the ${journal} journal` }),
        insertConfig: () => refuse({ doing: "insert the configuration" }),
        updateConfig: () => refuse({ doing: "update the configuration" }),
      })),
  };
}

/**
 * The production read deps over one home and one open cmux client, wrapped inert.
 *
 * @param home the state home the pass would run under
 * @param client the open cmux client, wrapped here
 * @param fleet where the recovery journal is read: a port over {@link inertFleetSeams}
 * @param port the plan register
 * @param bootPaceSeconds the pass's boot pacing bound, which the reseat deps are built with
 * @param tripped where each action reached is recorded
 * @returns the deps `readResumePreview` reads through
 */
export function resumeReadProductionDeps({
  home,
  client,
  fleet,
  port,
  bootPaceSeconds,
  tripped,
}: {
  home: string;
  client: CmuxHostSurface;
  fleet: FleetPort;
  port: PlanRegisterPort;
  bootPaceSeconds: number;
  tripped: string[];
}): FleetResumeReadDeps {
  const inert = inertClient({ client, tripped });
  const { docOf, env, look } = appResumeProductionDeps({ home });
  return {
    app: { docOf, env, look },
    chairCaughtUp: ({ sessionId }) => chairReoriented({ fleet, home, sessionId }),
    client: inert,
    fleet,
    home,
    nowIso,
    port,
    readConsole: consoleForecast,
    readLedger: () => readLedgerRows({ home }),
    readPin: () => readSupervisorPinDisposition({ home }),
    reseat: ({ rows, workspaces }) =>
      inertReseatDeps({
        base: reseatProductionDeps({
          client: inert,
          flags: { dryRun: true, force: false, model: undefined, namedStoreDir: undefined },
          home,
          ledgerModels: pinnedModelsByWorkspace({ rows, workspaces }),
          port,
          timeoutSeconds: bootPaceSeconds,
        }),
        tripped,
      }),
    sessionLive: ({ sessionId }) => liveRecordFor({ sessionId }) !== undefined,
  };
}
