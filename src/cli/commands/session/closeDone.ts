/**
 * `slopweaver session close-done` — close every spawned workspace whose work is over and whose screen is
 * idle, close the ledger rows whose workspaces are already gone, and print the count. The mechanism behind
 * the owner's six-times-in-a-day ask; the judgement is all in `../../../sessions/closeDone.ts`, and this file
 * is the socket, the journal reads and the ledger writes around it.
 *
 * THREE logs are read, once each, and handed to the pure planner: the board's docs, the session ledger, and
 * the ask-lifecycle log — that last one because the bot loop's own ask workers and answer reviewers answer to
 * no doc, and the only thing that says their turn is over is the ask's own history.
 *
 * A fourth read is per-child rather than once: `reviewPostureReader` asks `../../../live/turn/reviewPosture.ts`,
 * before the planner runs, whether the ask each REVIEW child belongs to still has a reviewer mid-verdict, and a
 * review the store cannot give is kept as one that does. It is the same reader `turn dispatch --sweep` uses,
 * deliberately, because the two verbs judging one state from two readers is the finding that put it there
 * (`../../../sessions/dispatchDoneEvidence.ts`).
 *
 * A second sweep closes what no ledger row names: a finished `fleet resume` tab (`./closeDoneShells.ts`), judged
 * against the fleet recovery journal, the one more log it reads. Before it, the sweep journals each seat the newest
 * attempt refused whose workspace its own listing no longer carries — the one fact `fleet health`, outside cmux,
 * cannot read for itself (`../../../fleet/goneSeats.ts`).
 *
 * A live seat on an open run with no done evidence is a PARK CANDIDATE (no parked seat stays in the fleet). `./closeDonePark.ts` identifies its one Claude Code session
 * from the process tree and the registry, journals its checkpoint — drafts included — when that session holds
 * the run, and closes it; every other case keeps the seat and says why.
 * A seat whose row carries the owner's STANDING-SESSION ruling is never a park candidate at all — it waits for the owner by
 * design (`../../../handover/standingSession.ts`) — and the park half reads that ruling again on its own fresh
 * journal read, so one recorded while the sweep runs still keeps the seat.
 *
 * A seat whose own run is done is asked one more question before its screen: does another open run still name its
 * worktree, or was it submitted to since its run ended (`../../../sessions/closeDoneCandidateHold.ts`). Answering the
 * first reads every board doc's journal once, lazily, through the sweep's one cached reader (`./closeDoneOpenRuns.ts`).
 *
 * One connection for the whole sweep: the inventory, every candidate's screen, and every close go over the
 * same client, so a fleet of fifty rows costs one socket rather than fifty.
 */

import { err, ok, type Result } from "#lib/result.js";
import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { githubToken } from "../../../config.js";
import { type FleetPort, fleetPort } from "../../../fleet/port.js";
import { readProcessStarts } from "../../../fleet/processStarts.js";
import type { HandoverDoc } from "../../../handover/doc.js";
import { runStateOf } from "../../../handover/ledger.js";
import { readRowPullRequests } from "../../../handover/rowPullRequestsRead.js";
import { type StandingSessionRuling, standingSessionRuling } from "../../../handover/standingSession.js";
import { scanBoard } from "../../../handover/store.js";
import { logger } from "../../../lib/logger.js";
import type { AskLedgerError } from "../../../live/ask/errors.js";
import { type AskLifecycleEvent, askLifecycleKey, parseAskLifecycleLog } from "../../../live/ask/lifecycle.js";
import { type AskLifecyclePort, slackAskLedgers } from "../../../live/ask/ports.js";
import { githubReadGraphql } from "../../../live/github/read.js";
import { readProcessTableWhole } from "../../../live/standing/inspect.js";
import type { ReviewPosture } from "../../../live/turn/leaseJudgement.js";
import { type TurnRecordPorts, turnRecordPorts } from "../../../live/turn/ports.js";
import { reviewPostureOf } from "../../../live/turn/reviewPosture.js";
import { codexThreadObserver } from "../../../measurement/codexOpenFiles.js";
import { type CmuxHostSurface, withCmuxSessionHost } from "../../../sessionHarness/cmuxHost.js";
import { inventoryProvesCmuxNotRunning } from "../../../sessionHarness/cmuxNotRunning.js";
import type { AppCloseDoneOutcome } from "../../../sessions/appCloseDone.js";
import { planCloseDone } from "../../../sessions/closeDone.js";
import type { OpenRunsAtWorktree } from "../../../sessions/closeDoneCandidateHold.js";
import { type CloseDoneOutcome, countCloseDone } from "../../../sessions/closeDoneOutcome.js";
import type { DispatchChild } from "../../../sessions/dispatchChildren.js";
import type { DoneEvidence } from "../../../sessions/dispatchDoneEvidence.js";
import { doneEvidenceOf } from "../../../sessions/doneEvidence.js";
import type { WatchTable } from "../../../sessions/keepAliveSeatClose.js";
import { scanSessions } from "../../../sessions/liveSessionStore.js";
import { heldReviewPosture, reviewChildrenToJudge } from "../../../sessions/reviewChildren.js";
import { foldSessions, parseSessionLog, type SessionItem } from "../../../sessions/session.js";
import { readSessionLogText } from "../../../sessions/sessionStore.js";
import { stateHomePaths } from "../../../stateHome.js";
import { claudeHomeDir } from "../../../supervisor/chairRead.js";
import { machineLoadStop } from "../../../worktree/prunePacing.js";
import type { TrashSettled } from "../../../worktree/reclaimTrash.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { productionResidueDeps, type ResidueDeps, reapSeatResidue } from "../cmux/worktreeResidue.js";
import { resolveHandoverDir } from "../handover/commandSupport.js";
import { type MonitorDeps, productionMonitorDeps } from "../monitor/deps.js";
import { type AppCloseDoneDeps, productionAppCloseDoneDeps, sweepAppRows } from "./closeDoneApp.js";
import { sweepItem } from "./closeDoneCandidate.js";
import { type FleetSweepReads, liveClaudeSessions, runningCmuxApp, sweepFleetUnderLock } from "./closeDoneFleet.js";
import type { KeepAliveSweep } from "./closeDoneKeepAlive.js";
import { cachedJournalReader, type JournalRead, openRunsReader } from "./closeDoneOpenRuns.js";
import type { ParkSeatDeps } from "./closeDoneParkLook.js";
import { type CloseDoneSwept, printCloseDoneText } from "./closeDonePrint.js";
import { closedSeats, parkedSeats, type ReclaimReport, reclaimClosedSeats } from "./closeDoneReclaim.js";
import { settleCheckoutTrash } from "./closeDoneTrash.js";
import { boolFlag, parseSessionArgs, sessionUsage, stringFlag, VERB_ARG_OFFSET } from "./core.js";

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
 * The done evidence for one slug, read from its run journal and its board doc.
 *
 * A journal that cannot be read is treated as no evidence — the safe direction — and said so on stderr,
 * because a read failure that silently kept a row every tick would be a done chat this verb never closes.
 */
function evidenceReader({
  readJournal,
  docsBySlug,
}: {
  readJournal: JournalRead;
  docsBySlug: ReadonlyMap<string, HandoverDoc>;
}): (args: { readonly slug: string }) => DoneEvidence | undefined {
  return ({ slug }) => {
    const journal = readJournal({ slug });
    if (journal.isErr()) {
      logger.error({ msg: `session close-done: could not read ${slug}'s run journal — ${journal.error.message}` });
      return doneEvidenceOf({ doc: docsBySlug.get(slug), events: [], run: undefined });
    }
    return doneEvidenceOf({
      doc: docsBySlug.get(slug),
      events: journal.value.events,
      run: runStateOf({ events: journal.value.events }),
    });
  };
}

/**
 * One slug's latest live standing-session ruling, read from its run journal. A journal that cannot be read answers
 * none here — `evidenceReader` has already said so on stderr — and the park half then keeps the seat on its own
 * unreadable journal, so the unread direction never parks a standing seat.
 */
function standingReader({
  readJournal,
}: {
  readJournal: JournalRead;
}): (args: { readonly slug: string }) => StandingSessionRuling | undefined {
  return ({ slug }) => {
    const journal = readJournal({ slug });
    if (journal.isErr()) {
      return undefined;
    }
    return standingSessionRuling({ events: journal.value.events });
  };
}

/**
 * Every journal-backed reader the sweep judges by, over ONE cached snapshot per slug for the whole sweep, cmux and app
 * rows alike: the done evidence, the open-run index and the standing ruling.
 */
function journalReaders({ docs, home }: { docs: readonly HandoverDoc[]; home: string }): {
  readonly evidenceFor: (args: { readonly slug: string }) => DoneEvidence | undefined;
  readonly openRunsIn: (args: { readonly worktree: string }) => OpenRunsAtWorktree;
  readonly standingFor: (args: { readonly slug: string }) => StandingSessionRuling | undefined;
} {
  const readJournal = cachedJournalReader({ runsDir: stateHomePaths({ home }).runs });
  return {
    evidenceFor: evidenceReader({ docsBySlug: new Map(docs.map((doc) => [doc.slug, doc] as const)), readJournal }),
    openRunsIn: openRunsReader({ docs, readJournal }),
    standingFor: standingReader({ readJournal }),
  };
}

/**
 * The session ledger's rows and the ask-lifecycle log's events, saying on stderr how many lines of either would not
 * read; each reader skips such a line.
 *
 * @param home the state home both logs live under
 * @returns the folded rows and the ask events
 */
async function readCloseDoneLedgers({ asks: asksPort, home }: { asks: AskLifecyclePort; home: string }): Promise<
  Result<
    {
      readonly asks: ReturnType<typeof parseAskLifecycleLog>;
      readonly rows: ReturnType<typeof foldSessions>;
    },
    AskLedgerError
  >
> {
  const { events, unreadable } = parseSessionLog({ text: readSessionLogText({ home }) });
  if (unreadable.length > 0) {
    logger.error({
      msg: `session close-done: ${String(unreadable.length)} line(s) of the session ledger could not be read`,
    });
  }
  const text = await asksPort.readAll({ home });
  if (text.isErr()) {
    return err(text.error);
  }
  const asks = parseAskLifecycleLog({ text: text.value });
  if (asks.unreadable.length > 0) {
    logger.error({
      msg: `session close-done: ${String(asks.unreadable.length)} line(s) of the ask-lifecycle log could not be read`,
    });
  }
  return ok({ asks, rows: foldSessions({ events }) });
}

/**
 * Read, from the store and before planning, the review posture of every review child the planner can ask about,
 * and hand back the synchronous lookup it takes. A posture the store cannot give is said on stderr and reads as a
 * reviewer mid-verdict (`heldReviewPosture`), so an outage keeps a seat rather than reaping a live reviewer.
 *
 * @param askEvents every parsed ask-lifecycle event
 * @param deps the sweep's home, clock and turn-record ports
 * @param rows the folded session ledger
 * @param workspaces every live workspace
 * @returns the planner's `reviewPostureFor`
 */
async function reviewPostureReader({
  askEvents,
  deps,
  rows,
  workspaces,
}: {
  askEvents: readonly AskLifecycleEvent[];
  deps: Pick<CloseDoneDeps, "home" | "nowIso" | "turnRecords">;
  rows: readonly SessionItem[];
  workspaces: readonly CmuxWorkspaceSummary[];
}): Promise<(args: { readonly child: DispatchChild }) => ReviewPosture> {
  const postures = new Map<string, ReviewPosture>();
  for (const child of reviewChildrenToJudge({ askEvents, rows, workspaces })) {
    const key = askLifecycleKey({ askIdentity: child.lifecycle });
    const read = await reviewPostureOf({
      askIdentity: child.lifecycle,
      home: deps.home,
      postedDigest: child.lifecycle.firstAnswer?.answerDigest,
      turnRecords: deps.turnRecords,
    });
    if (read.isErr()) {
      logger.error({
        msg: `session close-done: ${key}'s review could not be read, so its reviewer is kept — ${read.error.message}`,
      });
      continue;
    }
    postures.set(key, read.value);
  }
  return ({ child }) => {
    const posture = postures.get(askLifecycleKey({ askIdentity: child.lifecycle }));
    if (posture === undefined) {
      return heldReviewPosture({ nowIso: deps.nowIso });
    }
    return posture;
  };
}

/**
 * Run the whole sweep over an already-connected client: plan from the ledger and the live inventory, read
 * each candidate's screen, close what is idle, and return every row's outcome in ledger order.
 *
 * Exported so the sweep is provable against a fake client, a temp ledger and a temp board without a live
 * `cmux` — the socket is the only thing a unit test cannot own.
 *
 * @param deps the client, the state home, the board directory, the caller's own workspace and the clock
 * @returns every open row's outcome, or the message when the live inventory could not be read at all
 */
export async function closeDoneWithClient({
  deps,
}: {
  deps: CloseDoneDeps;
}): Promise<CloseDoneSwept | { readonly error: string }> {
  const workspaces = await deps.client.listWorkspaces();
  if (workspaces.isErr() && !inventoryProvesCmuxNotRunning({ error: workspaces.error })) {
    return { error: `the live cmux inventory could not be read — ${workspaces.error.message}` };
  }
  const board = scanBoard({ handoverDir: deps.handoverDir });
  if (board.isErr()) {
    return { error: `the board at ${deps.handoverDir} could not be read — ${board.error.message}` };
  }
  const ledgers = await readCloseDoneLedgers({ asks: deps.asks, home: deps.home });
  if (ledgers.isErr()) {
    return { error: `the ask ledger could not be read — ${ledgers.error.message}` };
  }
  const { asks, rows } = ledgers.value;
  const { evidenceFor, openRunsIn, standingFor } = journalReaders({ docs: board.value.docs, home: deps.home });
  const appSweep = { deps: deps.app, dryRun: deps.dryRun, evidenceFor, home: deps.home, nowIso: deps.nowIso };
  if (workspaces.isErr()) {
    return cmuxRowsKept({
      apps: await sweepAppRows({ ...appSweep, openRunsIn, rows, standingFor }),
      why: workspaces.error.message,
    });
  }
  const plan = planCloseDone({
    askEvents: asks.events,
    evidenceFor,
    nowIso: deps.nowIso,
    openRunsIn,
    ownWorkspaceId: deps.ownWorkspaceId,
    reviewPostureFor: await reviewPostureReader({ askEvents: asks.events, deps, rows, workspaces: workspaces.value }),
    rows,
    standingFor,
    workspaces: workspaces.value,
  });
  const outcomes: CloseDoneOutcome[] = [];
  const sweep: KeepAliveSweep = { blind: false, retiring: new Set() };
  for (const item of plan) {
    outcomes.push(await sweepItem({ deps, item, sweep }));
  }
  const apps = await sweepAppRows({ ...appSweep, openRunsIn, rows, standingFor });
  const fleet = await sweepFleetUnderLock({
    client: deps.client,
    dryRun: deps.dryRun,
    fleet: deps.fleet,
    home: deps.home,
    nowIso: deps.nowIso,
    ownWorkspaceId: deps.ownWorkspaceId,
    reads: deps.fleetReads,
    rows,
    workspaces: workspaces.value,
  });
  return { ...(await reapThenReclaim({ deps, outcomes })), apps, goneSeats: fleet.gone, shells: fleet.shells };
}

/**
 * The sweep with no cmux running: the app's rows judged as ever, and every cmux row KEPT as it was. A failure that
 * proves no cmux is running is still a failure, not an empty inventory, so no cmux row is drift-closed, no seat is
 * judged gone and no tree is reclaimed on it: a socket that failed to answer while cmux was up would otherwise close
 * live seats, and the chair's fill would seat duplicates on rows that read as holding nobody.
 *
 * @param apps the app rows' outcomes, swept as on any other run
 * @param why the failure that proved no cmux is running, carried into the refusals the report prints
 * @returns the swept report, holding no cmux outcome
 */
function cmuxRowsKept({ apps, why }: { apps: readonly AppCloseDoneOutcome[]; why: string }): CloseDoneSwept {
  const refusal = `no cmux is running, so every cmux row is kept as it was (${why})`;
  return {
    apps,
    goneSeats: [],
    outcomes: [],
    reclaimed: { outcomes: [], refusal },
    residue: { refusal, seats: [] },
    shells: [],
    trash: null,
  };
}

/**
 * The closed seats' residue reap, then their tree reclaim — the reap BEFORE, and whatever `--keep-worktrees`
 * says: a daemon is a process, not the tree, and a removed directory is one whose processes no `lsof` cwd read
 * can place any more.
 *
 * The trash is SETTLED last and never deleted here (`./closeDoneTrash.ts`): a batch is a seat's whole
 * `node_modules`, which this sweep's reading budget cannot finish, so the delete is `worktree prune --apply`'s.
 */
async function reapThenReclaim({
  deps,
  outcomes,
}: {
  deps: CloseDoneDeps;
  outcomes: readonly CloseDoneOutcome[];
}): Promise<Omit<CloseDoneSwept, "apps" | "goneSeats" | "shells">> {
  const seats = closedSeats({ outcomes });
  const residue = await reapSeatResidue({
    client: deps.client,
    deps: deps.residue,
    dryRun: deps.dryRun,
    home: deps.home,
    seats: [...seats, ...parkedSeats({ outcomes })],
  });
  let reclaimed: ReclaimReport = { outcomes: [], refusal: null };
  if (!deps.keepWorktrees) {
    const { client, dryRun, home, loadStop } = deps;
    reclaimed = await reclaimClosedSeats({
      deps: { client, dryRun, home, loadStop, nowMs: Date.parse(deps.nowIso) },
      seats,
    });
  }
  let trash: TrashSettled | null = null;
  if (!deps.dryRun) {
    trash = settleCheckoutTrash({ home: deps.home });
  }
  return { outcomes, reclaimed, residue, trash };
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
 * `session close-done` — the done-chat sweep, over a live cmux.
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export async function runSessionCloseDone(argv: readonly string[]): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: sessionUsage({ verb: "close-done" }) });
    return EXIT_OK;
  }
  const parsed = parseSessionArgs({ rest, verb: "close-done" });
  if (parsed.isErr()) {
    parsed.error.forEach((error) => {
      logger.error({ msg: error });
    });
    logger.error({ msg: sessionUsage({ verb: "close-done" }) });
    return EXIT_USAGE;
  }
  const home = resolveHome({ named: stringFlag({ name: "home", parsed: parsed.value }) });
  const dryRun = boolFlag({ name: "dry-run", parsed: parsed.value });
  const own = process.env["CMUX_WORKSPACE_ID"]?.trim();
  const swept = await withCmuxSessionHost({
    body: ({ host }) =>
      closeDoneWithClient({
        deps: {
          asks: slackAskLedgers().asks,
          turnRecords: turnRecordPorts(),
          client: host,
          dryRun,
          fleet: fleetPort(),
          fleetReads: { readApp: runningCmuxApp, readLiveSessions: liveClaudeSessions },
          handoverDir: resolveHandoverDir({ dir: stringFlag({ name: "dir", parsed: parsed.value }), home }),
          home,
          keepWorktrees: boolFlag({ name: "keep-worktrees", parsed: parsed.value }),
          // Routine always: the sweep takes one tree inside a tick's reading budget, and the disk-pressure drain
          // is the hourly prune's (`worktree/prunePacing.ts`).
          loadStop: () => machineLoadStop({ diskPressure: false }),
          monitor: productionMonitorDeps(),
          nowIso: new Date().toISOString(),
          ownWorkspaceId: own === undefined || own.length === 0 ? undefined : own,
          parkSeat: productionParkSeat({ home }),
          processTable: readProcessTableWhole,
          residue: productionResidueDeps({ home }),
          app: productionAppCloseDoneDeps({ home }),
        },
      }),
  });
  if ("error" in swept) {
    logger.error({ msg: `session close-done: ${swept.error}` });
    return EXIT_ERROR;
  }
  const counts = countCloseDone({ outcomes: swept.outcomes });
  const shellsFailed = swept.shells.filter((shell) => shell.kind === "close-failed").length;
  const appsFailed = swept.apps.filter((app) => app.kind === "close-failed").length;
  if (boolFlag({ name: "json", parsed: parsed.value })) {
    // Every field of the sweep, by name: `CloseDoneSwept` is exactly the report.
    logger.out({ line: JSON.stringify({ counts, dryRun, ...swept }) });
  } else {
    printCloseDoneText({ dryRun, swept });
  }
  return counts.failed > 0 || shellsFailed > 0 || appsFailed > 0 ? EXIT_ERROR : EXIT_OK;
}

export const sessionCloseDoneCommand = defineCommand({ run: runSessionCloseDone });
