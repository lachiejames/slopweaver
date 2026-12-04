/**
 * `slopweaver cmux takeover` — `docs/cmux-client/verbs-and-events.md` § 3's successor handoff as one verb: verify this session
 * is genuinely sweeping (its own hook events, else its own transcript — `./takeoverTranscript.ts`), resolve the
 * predecessor from the supervisor pin record (never cmux's flag), confirm its run has actually finished, then
 * pin/title/record this session, unpin and close the predecessor, in that order (`./takeoverSteps.ts`).
 * Either side may be a session the desktop app hosts instead of a cmux workspace; `./takeoverHosts.ts` holds those
 * gates and `./takeoverSteps.ts` steps 4–6 for every pairing of hosts, and the name stays `cmux takeover` so every caller keeps working.
 * The one pairing a successor cannot run, an app session over a live cmux chair, is the chair's: `--to app:<id>`
 * (`./takeoverToApp.ts`), after the app successor's own run of this verb recorded its claim. Refuses loudly (no `--force`) on any check failing — unpinning,
 * pinning and closing are the same destructive triad `docs/cmux-client/socket-and-measured-facts.md` § 2(e) already warns cmux enforces
 * no safety net over, and the whole point of this verb is that a successor stops skipping the last of those
 * steps (measured twice: `ws:402`, `ws:459`).
 *
 * ## Six steps, because closing the workspace was never the whole ending
 *
 * Step 6 records the predecessor's BOARD ROW closed. The five-step version retired the chair's workspace and
 * left its handover doc at `status: ready`, so every retired chair stayed in `RUN NOW` — 177 of them on the
 * live board — and a fill read one as available work and spawned a SECOND supervisor chair.
 * `../../../handover/supervisorSupersession.ts` carries that incident and the measurement. Step 6 sits AFTER
 * the destructive triad and can never fail the takeover: `./takeoverRow.ts` holds it, beside gate (c) that
 * reads the same row, and says why.
 *
 * Step 5 is `./takeoverClose.ts`: a retired chair always holds a live process, which cmux 0.65.2 refuses to close
 * unforced, so that file decides when force is safe. When it is not, the tab stays open with its ledger row for
 * `session close-done`, and step 6 still runs — the chair is retired either way.
 */
import { drainUntil, readCmuxEventAck } from "../../../cmux/eventStream.js";
import {
  type HookLeg,
  hookLegOfDrain,
  retainedWindowCursor,
  sweepArmedInEvents,
  sweepGateOutcome,
} from "../../../cmux/takeover.js";
import { logger } from "../../../lib/logger.js";
import { appSessionHarnessOver } from "../../../sessionHarness/appHarness.js";
import { type AppSessionClaim, appSessionClaim } from "../../../sessionHarness/appSessionOrigin.js";
import { APP_SOCKET_ROOT, type AppTransport, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { type CmuxHostSurface, withCmuxSessionHost } from "../../../sessionHarness/cmuxHost.js";
import type { SessionHarness } from "../../../sessionHarness/sessionHarness.js";
import { appPinLabel } from "../../../supervisor/appPin.js";
import { acquireSupervisorPinLock } from "../../../supervisor/pinLock.js";
import {
  detectSupervisorSession,
  supervisorSessionProblem,
  type VisibleSupervisorSession,
} from "../../../supervisor/session.js";
import { writeSuccessorClaim } from "../../../supervisor/successorClaimStore.js";
import type { TakeoverCaller } from "../../../supervisor/takeoverSeat.js";
import { claudeProjectsDir } from "../../../transcripts/source.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { parseCmuxVerb, stringFlag } from "./core.js";
import { targetWorkspaceId } from "./run.js";
import { appCallerSweepGate, predecessorGates, takeoverDryRunLine } from "./takeoverHosts.js";
import { runLockedTakeover } from "./takeoverLock.js";
import { ownerTurnGate, resolvedHome } from "./takeoverOwnerTurns.js";
import { performTakeover } from "./takeoverSteps.js";
import { runDirectedTakeover } from "./takeoverToApp.js";
import { readTranscriptLeg } from "./takeoverTranscript.js";

/** How long with no new frame before gate (a)'s drain decides nothing else is coming. */
const SWEEP_DRAIN_QUIET_MS = 750;

/**
 * The hard ceiling on gate (a)'s drain. Shorter than `cmux events`' own 30s: this is looking for ONE very
 * recent event (the sweep is armed on the successor's first turn), not draining a batch.
 */
const SWEEP_DRAIN_DEADLINE_MS = 15_000;

/** The filters both of gate (a)'s subscriptions use: the ack probe and the drain must describe the same window. */
const SWEEP_DRAIN_FILTERS = { categories: ["agent"], names: ["agent.hook.PreToolUse"] } as const;

/**
 * Gate (a)'s hook-event leg: learn cmux's retained window from a live-edge ack, then drain this workspace's own
 * PreToolUse events from inside it for the sweep arm (`retainedWindowCursor` says why never from `seq 0`).
 *
 * A POSITIVE result is unambiguous. A negative is a negative over the retained window only — named by its
 * oldest seq and earliest replayed instant so a reader can set it against when the session armed — and the
 * transcript leg is read after it either way.
 */
async function readHookLeg({ ownWorkspaceId }: { ownWorkspaceId: string }): Promise<HookLeg> {
  const probed = await readCmuxEventAck({ deadlineMs: SWEEP_DRAIN_DEADLINE_MS, subscription: SWEEP_DRAIN_FILTERS });
  if (probed.isErr()) {
    return { kind: "unreadable", why: probed.error.message };
  }
  const cursor = retainedWindowCursor({ oldestSeq: probed.value.oldestSeq });
  if ("unusable" in cursor) {
    return { kind: "unreadable", why: cursor.unusable };
  }
  const firstReplayedAt: string[] = [];
  const drained = await drainUntil({
    deadlineMs: SWEEP_DRAIN_DEADLINE_MS,
    quietMs: SWEEP_DRAIN_QUIET_MS,
    stopWhen: ({ event }) => {
      if (firstReplayedAt.length === 0) {
        firstReplayedAt.push(event.occurredAtIso);
      }
      return sweepArmedInEvents({ events: [event], workspaceId: ownWorkspaceId });
    },
    subscription: { ...SWEEP_DRAIN_FILTERS, afterSeq: cursor.afterSeq },
  });
  if (drained.isErr()) {
    return { kind: "unreadable", why: drained.error.message };
  }
  return hookLegOfDrain({
    matched: drained.value.match !== undefined,
    oldestSeq: drained.value.oldestSeq,
    windowStartIso: firstReplayedAt[0],
  });
}

/**
 * Gate (a): refuse unless one of the two witnesses proves the sweep has been armed — this workspace's own hook
 * events first, then this session's own transcript. The transcript is read after EVERY non-witnessing hook
 * disposition — a negative over the retained window and a failed drain alike — and never when the hook witnessed; the
 * second witness exists because Claude Code 2.1.296 runs no PreToolUse hook for `ScheduleWakeup`, see
 * `../../../cmux/takeover.ts`. A Codex session has no transcript leg yet, so it names why rather than reading one.
 */
async function ownSweepGate({
  harness,
  session,
}: {
  harness: Pick<SessionHarness, "resolve">;
  session: VisibleSupervisorSession;
}): Promise<{ readonly ownWorkspaceId: string } | number> {
  const ownTarget = await targetWorkspaceId({ env: process.env, harness, workspaceRef: undefined });
  if (ownTarget.isErr()) {
    logger.error({ msg: `cmux takeover: ${ownTarget.error.message}` });
    return EXIT_ERROR;
  }
  const ownWorkspaceId = ownTarget.value;
  const hook = await readHookLeg({ ownWorkspaceId });
  const outcome =
    hook.kind === "witnessed"
      ? sweepGateOutcome({ evidence: { hook } })
      : sweepGateOutcome({
          evidence: {
            hook,
            transcript: readTranscriptLeg({ env: process.env, session, projectsDir: claudeProjectsDir() }),
          },
        });
  if (!outcome.armed) {
    logger.error({ msg: `cmux takeover: refusing — ${outcome.refusal}` });
    return EXIT_ERROR;
  }
  logger.out({ line: `cmux takeover: step 1/6 — sweep armed: yes (${outcome.witness})` });
  return { ownWorkspaceId };
}

/**
 * After an app caller passed gates (a) and (a2), record its successor claim: the one thing a pinned cmux chair cannot
 * learn for itself before handing the seat over with `--to` (`../../../supervisor/successorClaim.ts`). A claim that
 * will not write never stops this takeover, which an app predecessor may still complete through the app alone.
 */
function recordSuccessorClaim({
  appSessionId,
  home,
  session,
}: {
  appSessionId: string;
  home: string | undefined;
  session: VisibleSupervisorSession;
}): void {
  const label = appPinLabel({ appSessionId });
  const written = writeSuccessorClaim({
    claim: { appSessionId, claimedAtIso: new Date().toISOString(), session },
    home: resolvedHome({ home }),
  });
  if (written.isErr()) {
    logger.error({ msg: `cmux takeover: ${label}'s successor claim was not recorded — ${written.error.message}` });
    return;
  }
  logger.out({
    line:
      `cmux takeover: recorded ${label}'s successor claim — when a cmux workspace holds the seat, the pinned ` +
      `chair hands it over with \`slopweaver cmux takeover --to ${label}\``,
  });
}

/**
 * Gate (a) for whichever host this session runs in: a cmux workspace's own hook events then transcript, unchanged,
 * or an app session the app vouches for, its picture then transcript (`./takeoverHosts.ts`).
 */
async function callerGate({
  claim,
  harness,
  session,
  transport,
}: {
  claim: AppSessionClaim | undefined;
  harness: Pick<SessionHarness, "resolve">;
  session: VisibleSupervisorSession;
  transport: AppTransport;
}): Promise<TakeoverCaller | number> {
  if (claim !== undefined) {
    return appCallerSweepGate({ claim, session, transport });
  }
  const sweep = await ownSweepGate({ harness, session });
  return typeof sweep === "number" ? sweep : { kind: "cmux", workspaceId: sweep.ownWorkspaceId };
}

/**
 * `cmux takeover` — the whole successor handoff, gated and ordered.
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export async function runCmuxTakeover(argv: readonly string[]): Promise<number> {
  const parsed = parseCmuxVerb({ argv, verb: "takeover" });
  if (typeof parsed === "number") {
    return parsed;
  }
  const home = stringFlag({ name: "home", parsed });
  const to = stringFlag({ name: "to", parsed });
  const dryRun = parsed.values["dry-run"] === true;
  // Detected ONCE: the sweep's transcript leg, the owner-turn receipts and the pin record all name this session,
  // and three reads of the environment could name three different ones.
  const detection = detectSupervisorSession({ env: process.env });
  if (detection.kind !== "active") {
    logger.error({ msg: `cmux takeover: refusing — ${supervisorSessionProblem({ detection })}` });
    return EXIT_ERROR;
  }
  const claim = appSessionClaim({ detection, env: process.env });
  if (claim.isErr()) {
    logger.error({ msg: `cmux takeover: refusing — ${claim.error.message}` });
    return EXIT_ERROR;
  }
  if (to !== undefined && claim.value !== undefined) {
    logger.error({
      msg: "cmux takeover: refusing — --to is run by the pinned cmux chair handing the seat over; an app session takes it with plain `slopweaver cmux takeover`",
    });
    return EXIT_ERROR;
  }
  const transport = socketAppTransport({ root: APP_SOCKET_ROOT });
  const appHarness = appSessionHarnessOver({ transport });
  return withCmuxSessionHost({
    body: async ({ harness, host: client }): Promise<number> => {
      if (to !== undefined) {
        return runDirectedTakeover({
          appHarness,
          callerSession: detection.session,
          client,
          dryRun,
          harness,
          home,
          to,
          transport,
        });
      }
      const caller = await callerGate({ claim: claim.value, harness, session: detection.session, transport });
      if (typeof caller === "number") {
        return caller;
      }
      return successorRunTakeover({ appHarness, caller, client, dryRun, home, session: detection.session });
    },
  });
}

/**
 * The successor-run takeover once gate (a) passed: the owner-turn gate, an app caller's successor claim, then the
 * predecessor gates and steps 4–6 under the supervisor-pin lock — or, on a dry run, the gates alone, unlocked.
 */
async function successorRunTakeover({
  appHarness,
  caller,
  client,
  dryRun,
  home,
  session,
}: {
  appHarness: Pick<SessionHarness, "close" | "resolve">;
  caller: TakeoverCaller;
  client: CmuxHostSurface;
  dryRun: boolean;
  home: string | undefined;
  session: VisibleSupervisorSession;
}): Promise<number> {
  const unread = ownerTurnGate({ home, reader: undefined, session });
  if (unread !== undefined) {
    for (const line of unread) {
      logger.error({ msg: line });
    }
    return EXIT_ERROR;
  }
  if (caller.kind === "app" && !dryRun) {
    recordSuccessorClaim({ appSessionId: caller.appSessionId, home, session });
  }
  if (dryRun) {
    // A dry run moves nothing, so it reads the seat unlocked and is never refused by a pin in flight.
    const predecessor = await predecessorGates({ appHarness, caller, client, home, session });
    if (typeof predecessor === "number") {
      return predecessor;
    }
    logger.out({ line: takeoverDryRunLine({ caller, predecessor }) });
    return EXIT_OK;
  }
  // From the first read of the seat to step 6, under the supervisor-pin lock (`./takeoverLock.ts`).
  return runLockedTakeover({
    act: ({ predecessor }) => performTakeover({ appHarness, caller, client, home, predecessor, session }),
    gates: () => predecessorGates({ appHarness, caller, client, home, session }),
    holdPinLock: () => acquireSupervisorPinLock({ home: resolvedHome({ home }), nowIso: new Date().toISOString() }),
  });
}

export const cmuxTakeoverCommand = defineCommand({ run: runCmuxTakeover });
