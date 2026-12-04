/**
 * `cmux takeover`'s steps 4–6, once `./takeoverHosts.ts` has gated the predecessor: seat this session, release the
 * predecessor, close it, and record its board row closed — for every pairing of hosts that file's table names.
 *
 * The successor is made durable BEFORE anything of the predecessor's is touched. The record is the seat
 * (`../../../supervisor/authority.ts`) and its write is atomic, so the seat moves at that one write: before it the
 * record names the predecessor, after it the successor. Nothing here removes a record — the successor's write
 * replaces it — so no failure, at any step, leaves the record naming nobody or a third session. A cmux successor's
 * pin and title come first, for display, and come back down if the record will not write.
 *
 * Every effect is a seam ({@link TakeoverMoveEffects}), so that ordering is tested with plain fakes.
 */
import { err, ok, type Result } from "#lib/result.js";
import { SUPERVISOR_WORKSPACE_TITLE } from "../../../cmux/supervisorWorkspace.js";
import { logger } from "../../../lib/logger.js";
import { readProcessTableWhole } from "../../../live/standing/inspect.js";
import type { CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import type { SessionHarness } from "../../../sessionHarness/sessionHarness.js";
import { appPinLabel } from "../../../supervisor/appPin.js";
import type { VisibleSupervisorSession } from "../../../supervisor/session.js";
import type { TakeoverCaller } from "../../../supervisor/takeoverSeat.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { recordAppSupervisorPin, recordSupervisorPin } from "./recordPin.js";
import { runAppTakeoverStep5, runTakeoverStep5 } from "./takeoverClose.js";
import { endGonePredecessorRow } from "./takeoverGone.js";
import { type GatedPredecessor, predecessorLabel } from "./takeoverHosts.js";
import { recordPredecessorRowClosed } from "./takeoverRow.js";

/** Every effect steps 4–6 take, in the order they take them. */
export interface TakeoverMoveEffects {
  /** A cmux successor's own pin and title, for display; `undefined` for an app successor, which has none. */
  readonly seatFlag: (() => Promise<Result<void, string>>) | undefined;
  /** Take a cmux successor's just-set pin back down after a failed record write. */
  readonly unseatFlag: () => Promise<Result<void, string>>;
  /** Replace the record with the successor, atomically: the one write that moves the seat. */
  readonly writeRecord: () => Result<void, string>;
  /** Unpin a cmux predecessor's workspace; `undefined` for an app or gone one, which has no pin to release. */
  readonly releasePredecessorFlag: (() => Promise<Result<void, string>>) | undefined;
  /** Close the predecessor, or end a gone one's ledger row; true when it closed. */
  readonly closePredecessor: () => Promise<boolean>;
  /** Record the predecessor's board row closed. */
  readonly closeBoardRow: () => void;
  readonly out: (options: { line: string }) => void;
  readonly error: (options: { line: string }) => void;
}

/**
 * Steps 4–6 over their effects: seat the successor durably, then release, close and retire the predecessor. Step 6
 * runs whatever step 5 did: the seat has moved and gate (c) read the run finished, so the chair is retired whether or
 * not it closed (`./takeoverRow.ts`).
 *
 * @param effects the effects, in production cmux, the record, the app and the board
 * @param successor the successor's label, as every line names it
 * @param predecessor the predecessor's label, as every line names it
 * @returns the process exit code
 */
export async function runTakeoverMoves({
  effects,
  successor,
  predecessor,
}: {
  effects: TakeoverMoveEffects;
  successor: string;
  predecessor: string;
}): Promise<number> {
  if (effects.seatFlag !== undefined) {
    const flagged = await effects.seatFlag();
    if (flagged.isErr()) {
      effects.error({
        line: `cmux takeover: ${flagged.error} — nothing recorded; the record still names ${predecessor}`,
      });
      return EXIT_ERROR;
    }
    effects.out({ line: `cmux takeover: step 4/6 — pinned and titled this session (${SUPERVISOR_WORKSPACE_TITLE})` });
  }
  const recorded = effects.writeRecord();
  if (recorded.isErr()) {
    effects.error({ line: `cmux takeover: ${await failedRecordLine({ effects, predecessor, why: recorded.error })}` });
    return EXIT_ERROR;
  }
  effects.out({ line: `cmux takeover: step 4/6 — recorded ${successor} as the supervisor` });
  let released = true;
  if (effects.releasePredecessorFlag !== undefined) {
    const unpinned = await effects.releasePredecessorFlag();
    released = unpinned.isOk();
    if (unpinned.isErr()) {
      effects.error({
        line:
          `cmux takeover: the record names ${successor}, but unpinning ${predecessor} failed (${unpinned.error}), so ` +
          `${predecessor} is a legacy predecessor workspace still running with a stale pin that names nobody — ` +
          `unpin it with \`slopweaver cmux unpin --workspace ${predecessor}\``,
      });
    } else {
      effects.out({ line: `cmux takeover: step 4/6 — unpinned ${predecessor}` });
    }
  }
  const closed = await effects.closePredecessor();
  effects.closeBoardRow();
  return closed && released ? EXIT_OK : EXIT_ERROR;
}

/**
 * What a failed record write says, after taking a cmux successor's just-set pin back down.
 *
 * @returns the line naming the failure, the rollback, and that the predecessor's record stands
 */
async function failedRecordLine({
  effects,
  predecessor,
  why,
}: {
  effects: TakeoverMoveEffects;
  predecessor: string;
  why: string;
}): Promise<string> {
  const failed = `the supervisor pin record would not write (${why})`;
  const kept = `the record still names ${predecessor}, which keeps the seat`;
  if (effects.seatFlag === undefined) {
    return `${failed}; ${kept}`;
  }
  const down = await effects.unseatFlag();
  if (down.isErr()) {
    return (
      `${failed}; ${kept}, and taking this workspace's pin back down failed too (${down.error}), so that pin is stale ` +
      "and names nobody — clear it with `slopweaver cmux unpin`"
    );
  }
  return `${failed}; this workspace's pin was taken back down, and ${kept}`;
}

/**
 * Step 5 for any predecessor: close a cmux one in cmux, an app one through the desktop app, and end a gone one's
 * ledger row, since no host holds it to close.
 *
 * @returns true when it closed, or was gone and its ledger row ended
 */
async function closePredecessor({
  appHarness,
  client,
  home,
  predecessor,
}: {
  appHarness: Pick<SessionHarness, "close">;
  client: CmuxHostSurface;
  home: string | undefined;
  predecessor: GatedPredecessor;
}): Promise<boolean> {
  if (predecessor.kind === "cmux") {
    return runTakeoverStep5({
      client,
      home,
      predecessorId: predecessor.workspace.workspaceId,
      predecessorRef: predecessor.workspace.workspaceRef,
      predecessorRow: predecessor.run.row,
      processTable: readProcessTableWhole,
    });
  }
  if (predecessor.kind === "gone") {
    return endGonePredecessorRow({ home, nowIso: new Date().toISOString(), run: predecessor.run });
  }
  return runAppTakeoverStep5({
    harness: appHarness,
    home,
    label: predecessor.label,
    row: predecessor.run.row,
    target: predecessor.target,
  });
}

/**
 * Raise the successor's cmux flag and title it the supervisor. A failed title takes the flag it had just raised back
 * down, so no tab shows pinned for a move that failed; a flag that will not come down is said on stderr with the
 * command that takes it down, and the move still fails on the title's own error.
 *
 * @param client the cmux calls the seat makes
 * @param workspaceId the successor's own workspace
 * @returns ok once flagged and titled, or why not
 */
export async function seatCmuxFlag({
  client,
  workspaceId,
}: {
  client: Pick<CmuxHostSurface, "pinWorkspace" | "renameWorkspace" | "unpinWorkspace">;
  workspaceId: string;
}): Promise<Result<void, string>> {
  const pinned = await client.pinWorkspace({ workspaceId });
  if (pinned.isErr()) {
    return err(pinned.error.message);
  }
  const renamed = await client.renameWorkspace({ title: SUPERVISOR_WORKSPACE_TITLE, workspaceId });
  if (renamed.isOk()) {
    return ok(undefined);
  }
  const unpinned = await client.unpinWorkspace({ workspaceId });
  if (unpinned.isErr()) {
    logger.error({
      msg: `cmux takeover: the pinned flag on ${workspaceId} could not be taken back down after the failed title (${unpinned.error.message}); it names nobody, and \`slopweaver cmux unpin --workspace ${workspaceId}\` takes it down`,
    });
  }
  return err(renamed.error.message);
}

/**
 * The successor's own seat effects: a cmux workspace's pin, title and record, or an app session's record.
 *
 * @returns the label it is known by and its seat effects
 */
async function successorSeat({
  caller,
  client,
  home,
  session,
}: {
  caller: TakeoverCaller;
  client: CmuxHostSurface;
  home: string | undefined;
  session: VisibleSupervisorSession;
}): Promise<{ readonly label: string } & Pick<TakeoverMoveEffects, "seatFlag" | "unseatFlag" | "writeRecord">> {
  const homeOption = home === undefined ? {} : { home };
  if (caller.kind === "app") {
    const { appSessionId } = caller;
    return {
      label: appPinLabel({ appSessionId }),
      seatFlag: undefined,
      unseatFlag: async () => ok(undefined),
      writeRecord: () =>
        recordAppSupervisorPin({ appSessionId, nowIso: new Date().toISOString(), session, ...homeOption }),
    };
  }
  const { workspaceId } = caller;
  // The ref the successor is really known by, for the record and step 6's witness; an unresolved one is no reason
  // to stop, since the id names the same workspace.
  const resolved = await client.resolveWorkspace({ ref: workspaceId });
  const label = resolved.isOk() ? resolved.value.workspaceRef : workspaceId;
  return {
    label,
    seatFlag: () => seatCmuxFlag({ client, workspaceId }),
    unseatFlag: async () => (await client.unpinWorkspace({ workspaceId })).mapErr((e) => e.message),
    writeRecord: () =>
      recordSupervisorPin({
        detection: { kind: "active", session },
        nowIso: new Date().toISOString(),
        workspaceId,
        workspaceRef: label,
        ...homeOption,
      }),
  };
}

/**
 * Steps 4–6 for any pairing of hosts, over the production effects.
 *
 * @param appHarness the app session harness, of which only `close` is used here
 * @param caller the session taking the seat
 * @param client the takeover's cmux connection
 * @param home the state home everything is recorded under
 * @param predecessor the gated predecessor
 * @param session the visible session the pin record names
 * @returns the process exit code
 */
export async function performTakeover({
  appHarness,
  caller,
  client,
  home,
  predecessor,
  session,
}: {
  appHarness: Pick<SessionHarness, "close">;
  caller: TakeoverCaller;
  client: CmuxHostSurface;
  home: string | undefined;
  predecessor: GatedPredecessor;
  session: VisibleSupervisorSession;
}): Promise<number> {
  const seat = await successorSeat({ caller, client, home, session });
  const cmuxPredecessor = predecessor.kind === "cmux" ? predecessor.workspace.workspaceId : undefined;
  return runTakeoverMoves({
    effects: {
      closeBoardRow: () => {
        recordPredecessorRowClosed({ home, predecessorSlug: predecessor.run.slug, successorLabel: seat.label });
      },
      closePredecessor: () => closePredecessor({ appHarness, client, home, predecessor }),
      error: ({ line }) => {
        logger.error({ msg: line });
      },
      out: ({ line }) => {
        logger.out({ line });
      },
      releasePredecessorFlag:
        cmuxPredecessor === undefined
          ? undefined
          : async () => (await client.unpinWorkspace({ workspaceId: cmuxPredecessor })).mapErr((e) => e.message),
      seatFlag: seat.seatFlag,
      unseatFlag: seat.unseatFlag,
      writeRecord: seat.writeRecord,
    },
    predecessor: predecessorLabel({ predecessor }),
    successor: seat.label,
  });
}
