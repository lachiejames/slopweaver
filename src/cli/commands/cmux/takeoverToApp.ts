/**
 * `slopweaver cmux takeover --to app:<id>` — the recorded cmux chair hands the seat to a desktop-app session. The pure
 * decisions are `../../../supervisor/directedTakeover.ts`, the writes `./takeoverToAppSteps.ts`; this file gates.
 *
 * ## Why the chair runs it, not the successor
 *
 * cmux refuses any process it did not start, so a takeover run from inside the app cannot list, unpin or close the
 * cmux chair (`CMUX_UNREADABLE`). The chair can, so it runs the move. Before any of that, the successor ran plain
 * `cmux takeover` itself: the app vouched for it, its sweep and owner-turn gates passed, and it recorded its successor
 * claim (`../../../supervisor/successorClaim.ts`). Every gate is read again here, about the successor: the claim, the
 * app holding it live, its one ledger row and supervisor doc, its sweep and its owner-turn receipts. Those run before
 * the lock, as gate (a) does; this chair's own pin and run are read under it, as gates (b) and (c) are, and so are the
 * claim, the app session, its row and its doc once more, the instant before the first write.
 */

import type { OperationLockHandle } from "../../../admit/operationLock.js";
import { isSafeSlug } from "../../../handover/runStore.js";
import { readExactDoc } from "../../../handover/store.js";
import { logger } from "../../../lib/logger.js";
import type { AppTransport } from "../../../sessionHarness/appSocketTransport.js";
import type { CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import type { SessionHarness } from "../../../sessionHarness/sessionHarness.js";
import { foldSessions, parseSessionLog } from "../../../sessions/session.js";
import { readSessionLogText } from "../../../sessions/sessionStore.js";
import { readSupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { stateHomePaths } from "../../../stateHome.js";
import { appPinLabel } from "../../../supervisor/appPin.js";
import {
  type DirectedSuccessorDoc,
  directedSuccessorClaim,
  directedSuccessorRole,
  directedSuccessorRow,
  directedTakeoverDryRunLine,
  parseDirectedTakeoverTarget,
  resolveDirectedCmuxPredecessor,
} from "../../../supervisor/directedTakeover.js";
import { acquireSupervisorPinLock } from "../../../supervisor/pinLock.js";
import { CLAUDE_CODE_SESSION_ID_ENV, type VisibleSupervisorSession } from "../../../supervisor/session.js";
import { readSuccessorClaim } from "../../../supervisor/successorClaimStore.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { targetWorkspaceId } from "./run.js";
import { appSessionSweepOutcome } from "./takeoverHosts.js";
import { ownerTurnGate, resolvedHome } from "./takeoverOwnerTurns.js";
import { type PredecessorRun, predecessorRunGate, realDirOrLiteral } from "./takeoverRow.js";
import { performDirectedTakeover, productionDirectedEffects } from "./takeoverToAppSteps.js";

/** The successor once every gate about it passed: its id and run, and the visible session and instant its claim names. */
interface GatedSuccessor {
  readonly appSessionId: string;
  readonly claimedAtIso: string;
  readonly session: VisibleSupervisorSession;
  readonly slug: string;
}

/** This chair once gates (b) and (c) passed: its own workspace, and the run and ledger row it answers to. */
interface GatedSelf {
  readonly workspaceId: string;
  readonly workspaceRef: string;
  readonly run: PredecessorRun;
}

/** The cmux operations the directed takeover reaches: the inventory, the unpin and the self-close. */
type DirectedCmuxSurface = Pick<CmuxHostSurface, "closeWorkspace" | "listWorkspaces" | "unpinWorkspace">;

/** Print one refusal and answer the exit code that stops the takeover. */
function refused({ line }: { line: string }): number {
  logger.error({ msg: `cmux takeover: refusing — ${line}` });
  return EXIT_ERROR;
}

/** The successor's doc by exact slug, as the pure role check reads it. */
function successorDoc({ home, slug }: { home: string; slug: string }): DirectedSuccessorDoc {
  if (!isSafeSlug({ slug })) {
    return { kind: "unreadable", why: `${slug} is not a slug the board can open` };
  }
  const found = readExactDoc({ handoverDir: stateHomePaths({ home }).handovers, slug });
  if (found.isErr()) {
    return { kind: "unreadable", why: found.error.message };
  }
  if (found.value === undefined) {
    return { kind: "none" };
  }
  return { archived: found.value.archived, kind: "doc", role: found.value.doc.role };
}

/**
 * Whether the named app session is a supervisor seat with a claim: the claim, the app holding it live, its one open
 * ledger row in the directory the app reports, and that row's doc live with `role: supervisor`.
 */
async function successorSeatGates({
  appHarness,
  appSessionId,
  callerSession,
  home,
}: {
  appHarness: Pick<SessionHarness, "resolve">;
  appSessionId: string;
  callerSession: VisibleSupervisorSession;
  home: string;
}): Promise<GatedSuccessor | number> {
  const label = appPinLabel({ appSessionId });
  const claim = directedSuccessorClaim({
    appSessionId,
    callerSessionId: callerSession.id,
    disposition: readSuccessorClaim({ home }),
  });
  if (claim.isErr()) {
    return refused({ line: claim.error.message });
  }
  const resolved = await appHarness.resolve({ handle: label });
  if (resolved.isErr()) {
    return refused({ line: `${label} is not live in the desktop app: ${resolved.error.message}` });
  }
  const row = directedSuccessorRow({
    appSessionId,
    canonicalDir: realDirOrLiteral,
    directory: resolved.value.session.directory,
    rows: foldSessions({ events: parseSessionLog({ text: readSessionLogText({ home }) }).events }),
  });
  if (row.isErr()) {
    return refused({ line: row.error.message });
  }
  const { slug } = row.value;
  const role = directedSuccessorRole({ appSessionId, doc: successorDoc({ home, slug }), slug });
  if (role.isErr()) {
    return refused({ line: role.error.message });
  }
  return { appSessionId, claimedAtIso: claim.value.claimedAtIso, session: claim.value.session, slug };
}

/**
 * Under the lock, just before the first write: every seat gate again — the app still holds the session live, its one
 * row and supervisor doc still stand — and the claim is still the one gated before the lock. A claim is only ever
 * written under this same lock (`../../../supervisor/successorClaimStore.ts`), so it cannot change after this read;
 * the app session's own life is not under the lock, so this narrows that window to the write rather than closing it.
 */
async function successorStillSeated({
  appHarness,
  callerSession,
  home,
  successor,
}: {
  appHarness: Pick<SessionHarness, "resolve">;
  callerSession: VisibleSupervisorSession;
  home: string;
  successor: GatedSuccessor;
}): Promise<number | undefined> {
  const now = await successorSeatGates({ appHarness, appSessionId: successor.appSessionId, callerSession, home });
  if (typeof now === "number") {
    return now;
  }
  if (now.claimedAtIso !== successor.claimedAtIso || now.session.id !== successor.session.id) {
    return refused({
      line: `the successor claim was replaced while this takeover ran (recorded ${successor.claimedAtIso}, now ${now.claimedAtIso}) — run it again`,
    });
  }
  return undefined;
}

/**
 * The successor's own gates (a) and (a2), read about it: its sweep from its app picture, else the transcript of the
 * session its claim names, and that session's owner-turn receipts.
 */
async function successorReadGates({
  home,
  successor,
  transport,
}: {
  home: string;
  successor: GatedSuccessor;
  transport: AppTransport;
}): Promise<number | undefined> {
  const label = appPinLabel({ appSessionId: successor.appSessionId });
  const sweep = await appSessionSweepOutcome({
    appSessionId: successor.appSessionId,
    env: { [CLAUDE_CODE_SESSION_ID_ENV]: successor.session.id },
    session: successor.session,
    transport,
  });
  if (!sweep.armed) {
    return refused({ line: `the successor ${label}: ${sweep.refusal}` });
  }
  logger.out({ line: `cmux takeover: step 1/6 — successor sweep armed: yes (${sweep.witness})` });
  const unread = ownerTurnGate({ home, reader: label, session: successor.session });
  if (unread === undefined) {
    return undefined;
  }
  for (const line of unread) {
    logger.error({ msg: line });
  }
  return EXIT_ERROR;
}

/**
 * Gates (b) and (c) with this chair as the predecessor: the pin record names this session in this workspace, and this
 * chair's own run reads finished.
 */
async function selfGates({
  callerSession,
  client,
  home,
  ownWorkspaceId,
}: {
  callerSession: VisibleSupervisorSession;
  client: Pick<CmuxHostSurface, "listWorkspaces">;
  home: string;
  ownWorkspaceId: string;
}): Promise<GatedSelf | number> {
  const workspaces = await client.listWorkspaces();
  if (workspaces.isErr()) {
    return refused({ line: `cmux could not be read: ${workspaces.error.message}` });
  }
  const own = resolveDirectedCmuxPredecessor({
    callerSession,
    callerWorkspaceId: ownWorkspaceId,
    disposition: readSupervisorPinDisposition({ home }),
    workspaces: workspaces.value,
  });
  if (own.isErr()) {
    return refused({ line: own.error.message });
  }
  logger.out({ line: `cmux takeover: step 2/6 — predecessor resolved: ${own.value.workspaceRef}, this workspace` });
  const run = predecessorRunGate({ home, predecessor: own.value, workspaces: workspaces.value });
  if ("refusal" in run) {
    return refused({ line: run.refusal });
  }
  return { run, workspaceId: own.value.workspaceId, workspaceRef: own.value.workspaceRef };
}

/**
 * The lock's release, attempted exactly once however often it is called, answering whether it really released: a
 * failed release only warns, so the warning is what tells the self-close not to run.
 */
function releaseOnce({ lock }: { lock: OperationLockHandle }): () => boolean {
  let releasedOk: boolean | undefined;
  return (): boolean => {
    if (releasedOk === undefined) {
      const failures: string[] = [];
      lock.release({
        warn: ({ line }) => {
          failures.push(line);
        },
      });
      for (const line of failures) {
        logger.error({ msg: line });
      }
      releasedOk = failures.length === 0;
    }
    return releasedOk;
  };
}

/**
 * Under the supervisor-pin lock: gate this chair, gate the successor again, then make the move. The release runs
 * before the self-close (`./takeoverToAppSteps.ts`), else on the way out.
 */
async function lockedMove({
  appHarness,
  callerSession,
  client,
  home,
  ownWorkspaceId,
  successor,
}: {
  appHarness: Pick<SessionHarness, "resolve">;
  callerSession: VisibleSupervisorSession;
  client: DirectedCmuxSurface;
  home: string;
  ownWorkspaceId: string;
  successor: GatedSuccessor;
}): Promise<number> {
  const lock = acquireSupervisorPinLock({ home, nowIso: new Date().toISOString() });
  if (lock.isErr()) {
    return refused({ line: lock.error.message });
  }
  const releaseLock = releaseOnce({ lock: lock.value });
  try {
    const self = await selfGates({ callerSession, client, home, ownWorkspaceId });
    if (typeof self === "number") {
      return self;
    }
    const changed = await successorStillSeated({ appHarness, callerSession, home, successor });
    if (changed !== undefined) {
      return changed;
    }
    const effects = productionDirectedEffects({
      client,
      home,
      releaseLock,
      self: { row: self.run.row, slug: self.run.slug, workspaceId: self.workspaceId },
      successor,
    });
    const appLabel = appPinLabel({ appSessionId: successor.appSessionId });
    return await performDirectedTakeover({ appLabel, effects, selfRef: self.workspaceRef });
  } finally {
    releaseLock();
  }
}

/**
 * `cmux takeover --to app:<id>`, run by the pinned cmux chair: gate the successor, then under the pin lock gate this
 * chair and make the move. `--dry-run` runs every gate and stops.
 *
 * @param appHarness the app session harness, of which only `resolve` is used
 * @param callerSession the visible session running this, the chair handing over
 * @param client the takeover's cmux connection
 * @param dryRun whether to stop after the gates
 * @param harness the cmux session harness, to resolve this process's own workspace
 * @param home the `--home` flag's value, when one was typed
 * @param to the `--to` flag's value
 * @param transport the request channel to the app's control plane
 * @returns the process exit code
 */
export async function runDirectedTakeover({
  appHarness,
  callerSession,
  client,
  dryRun,
  harness,
  home,
  to,
  transport,
}: {
  appHarness: Pick<SessionHarness, "resolve">;
  callerSession: VisibleSupervisorSession;
  client: DirectedCmuxSurface;
  dryRun: boolean;
  harness: Pick<SessionHarness, "resolve">;
  home: string | undefined;
  to: string;
  transport: AppTransport;
}): Promise<number> {
  const target = parseDirectedTakeoverTarget({ text: to });
  if (target.isErr()) {
    return refused({ line: target.error.message });
  }
  const stateHome = resolvedHome({ home });
  const ownTarget = await targetWorkspaceId({ env: process.env, harness, workspaceRef: undefined });
  if (ownTarget.isErr()) {
    return refused({ line: ownTarget.error.message });
  }
  const gates = { appHarness, appSessionId: target.value, callerSession, home: stateHome };
  const successor = await successorSeatGates(gates);
  if (typeof successor === "number") {
    return successor;
  }
  const label = appPinLabel({ appSessionId: successor.appSessionId });
  logger.out({ line: `cmux takeover: step 0/6 — successor ${label} runs ${successor.slug}, role: supervisor` });
  const reads = await successorReadGates({ home: stateHome, successor, transport });
  if (reads !== undefined) {
    return reads;
  }
  if (!dryRun) {
    const move = { appHarness, callerSession, client, home: stateHome, ownWorkspaceId: ownTarget.value };
    return lockedMove({ ...move, successor });
  }
  // A dry run moves nothing, so it reads the seat unlocked, as the successor-run takeover's does.
  const self = await selfGates({ callerSession, client, home: stateHome, ownWorkspaceId: ownTarget.value });
  if (typeof self === "number") {
    return self;
  }
  const line = directedTakeoverDryRunLine({
    appSessionId: target.value,
    predecessorRef: self.workspaceRef,
    predecessorSlug: self.run.slug,
  });
  logger.out({ line });
  return EXIT_OK;
}
