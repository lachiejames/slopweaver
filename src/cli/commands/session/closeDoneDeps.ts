/**
 * What one `session close-done` sweep needs from its environment, and the production edges that supply it. Split out
 * of `./closeDone.ts` along the seam its own header draws: that file is the sweep over an already-connected client,
 * and this one is every seam it runs through — so a test hands it a fake client and a temp home, and the verb hands it
 * the real ones.
 */
import { githubToken } from "../../../config.js";
import { type FleetPort, fleetPort } from "../../../fleet/port.js";
import { readProcessStarts } from "../../../fleet/processStarts.js";
import { readRowPullRequests } from "../../../handover/rowPullRequestsRead.js";
import { type AskLifecyclePort, slackAskLedgers } from "../../../live/ask/ports.js";
import { githubReadGraphql } from "../../../live/github/read.js";
import { readProcessTableWhole } from "../../../live/standing/inspect.js";
import { type TurnRecordPorts, turnRecordPorts } from "../../../live/turn/ports.js";
import { codexThreadObserver } from "../../../measurement/codexOpenFiles.js";
import type { CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import type { WatchTable } from "../../../sessions/keepAliveSeatClose.js";
import { scanSessions } from "../../../sessions/liveSessionStore.js";
import { claudeHomeDir } from "../../../supervisor/chairRead.js";
import { machineLoadStop } from "../../../worktree/prunePacing.js";
import { productionResidueDeps, type ResidueDeps } from "../cmux/worktreeResidue.js";
import { type MonitorDeps, productionMonitorDeps } from "../monitor/deps.js";
import { type AppCloseDoneDeps, productionAppCloseDoneDeps } from "./closeDoneApp.js";
import { type FleetSweepReads, liveClaudeSessions, runningCmuxApp } from "./closeDoneFleet.js";
import type { ParkSeatDeps } from "./closeDoneParkLook.js";

/** What one sweep needs from its environment, so a test can hand it a fake client and a temp home. */
export interface CloseDoneDeps {
  /** The ask-lifecycle ledger the sweep reads each seat's ask from. */
  readonly asks: AskLifecyclePort;
  /** The review and turn-journal records each review child's posture is read from, before the sweep plans. */
  readonly turnRecords: TurnRecordPorts;
  readonly client: CmuxHostSurface;
  /** The state home holding the session ledger and the run journals. */
  readonly home: string;
  /** The board directory holding the docs. */
  readonly handoverDir: string;
  /** The caller's own workspace id (`CMUX_WORKSPACE_ID`), or `undefined` outside cmux. */
  readonly ownWorkspaceId: string | undefined;
  readonly nowIso: string;
  readonly dryRun: boolean;
  /**
   * Leave every closed seat's worktree on disk.
   *
   * A narrowing switch for an operator who wants the close without the reclaim — not a policy refusal, so
   * it carries no escape-hatch row. The default is to reclaim, because a seat that is over is the cheapest
   * moment its tree will ever be: the daily `worktree prune` row clears roughly fifteen trees in its
   * budget, which a busy day outruns.
   */
  readonly keepWorktrees: boolean;
  /**
   * The process, cwd, kill and checkout seams the residue reap runs through (`../cmux/worktreeResidue.ts`).
   * REQUIRED rather than defaulted, so no caller — a unit test least of all — can reach the real process
   * table and `process.kill` by leaving it out.
   */
  readonly residue: ResidueDeps;
  /**
   * Why no further tree may be deleted right now, or null: the machine's load gate in production
   * (`../../../worktree/prunePacing.ts`), injected so a test does not depend on how busy its machine is.
   */
  readonly loadStop: () => string | null;
  /** The registry and process reads that name a parking seat's session (`./closeDonePark.ts`). */
  readonly parkSeat: ParkSeatDeps;
  /**
   * The running cmux app and the live Claude sessions — a ref is only comparable inside one run of the app, and a
   * session outside cmux could be a refused seat's orphan, so an unreadable either finds no recovery seat gone
   * (`../../../fleet/goneSeats.ts`).
   */
  readonly fleetReads: FleetSweepReads;
  /** The fleet recovery journal the gone seats are judged on and appended to. */
  readonly fleet: FleetPort;
  /**
   * One fresh whole read of the process table, each row with its state, taken per keep-alive seat right before it
   * is judged (`./closeDoneKeepAlive.ts`). REQUIRED, so no test reaches the real `ps` by leaving it out.
   */
  readonly processTable: () => WatchTable;
  /**
   * The seams the idle park's `steer-at-risk` pass runs through (`./closeDonePark.ts`). REQUIRED, like
   * {@link CloseDoneDeps.residue}, so no test reaches the real note launcher or Chrome by leaving it out.
   */
  readonly monitor: MonitorDeps;
  /**
   * The desktop app's lifecycle reads and the guarded close the app rows are swept through (`./closeDoneApp.ts`).
   * REQUIRED, so no test reaches the real app socket by leaving it out.
   */
  readonly app: AppCloseDoneDeps;
}

/**
 * The park half's live reads: the Claude Code session registry, process starts, Codex's open files and GitHub.
 *
 * @returns the reads `closeDoneWithClient` proves a seat parked with
 */
function productionParkSeat({ home }: { home: string }): ParkSeatDeps {
  return {
    registry: () => scanSessions({ sessionsDir: `${claudeHomeDir()}/sessions` }),
    starts: readProcessStarts,
    // A FRESH lazy scan per look, so the last look before a close re-proves who holds the thread;
    // `lsof` runs only for a seat with no Claude Code session in its tree.
    codexThreads: codexThreadObserver,
    // The token resolves only when a seat proved parked asks, so a sweep with nothing to park reads nothing.
    ownPullRequests: ({ slug }) =>
      readRowPullRequests({ graphql: githubReadGraphql({ token: githubToken({ home }) }), home, row: slug }),
  };
}

/**
 * The real edges one sweep runs through, over the live cmux host the verb connected.
 *
 * @param client the connected cmux host
 * @param home the resolved state home
 * @param handoverDir the board directory holding the docs
 * @param ownWorkspaceId the caller's own workspace id, or `undefined` outside cmux
 * @param dryRun whether to close and reclaim nothing
 * @param keepWorktrees whether to leave every closed seat's worktree on disk
 * @returns the production dependencies
 */
export function productionCloseDoneDeps({
  client,
  home,
  handoverDir,
  ownWorkspaceId,
  dryRun,
  keepWorktrees,
}: {
  client: CmuxHostSurface;
  home: string;
  handoverDir: string;
  ownWorkspaceId: string | undefined;
  dryRun: boolean;
  keepWorktrees: boolean;
}): CloseDoneDeps {
  return {
    asks: slackAskLedgers().asks,
    turnRecords: turnRecordPorts(),
    client,
    dryRun,
    fleet: fleetPort(),
    fleetReads: { readApp: runningCmuxApp, readLiveSessions: liveClaudeSessions },
    handoverDir,
    home,
    keepWorktrees,
    // Routine always: the sweep takes one tree inside a tick's reading budget, and the disk-pressure drain
    // is the hourly prune's (`worktree/prunePacing.ts`).
    loadStop: () => machineLoadStop({ diskPressure: false }),
    monitor: productionMonitorDeps(),
    nowIso: new Date().toISOString(),
    ownWorkspaceId,
    parkSeat: productionParkSeat({ home }),
    processTable: readProcessTableWhole,
    residue: productionResidueDeps({ home }),
    app: productionAppCloseDoneDeps({ home }),
  };
}
