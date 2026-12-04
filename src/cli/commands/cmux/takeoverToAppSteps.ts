/**
 * `cmux takeover --to app:<id>`'s writes once every gate passed (`./takeoverToApp.ts`), in the one order whose every
 * crash point still leaves a chair: record the app session as the supervisor, THEN unpin this workspace, close this
 * chair's board row and ledger row, print the final line, release the pin lock, and force-close this workspace last.
 *
 * The record IS the seat (`../../../supervisor/authority.ts`), so the seat moves at the one atomic record write: before
 * it, the record names this chair; after it, the app session — never nobody, never both. A crash after the record and
 * before the unpin leaves only a stale cmux flag on this workspace, which names nobody and blocks nothing; this
 * workspace is then a legacy predecessor still running, to unpin and close by hand. Nothing after the record removes
 * it, whatever fails. When the board row or the ledger row will not close, this workspace stays open to repair them
 * from.
 *
 * The self-close is forced: this process is the live work inside the workspace, so an unforced close is always
 * refused and its screen always reads busy. It runs only once every write has landed and the lock really released: a
 * release that fails leaves this workspace open, never closed while it may still hold the lock.
 */
import { err, ok, type Result } from "#lib/result.js";
import { logger } from "../../../lib/logger.js";
import type { CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import type { SessionItem } from "../../../sessions/session.js";
import { appendSessionEvent } from "../../../sessions/sessionStore.js";
import { appPinLabel } from "../../../supervisor/appPin.js";
import type { VisibleSupervisorSession } from "../../../supervisor/session.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { recordAppSupervisorPin } from "./recordPin.js";
import { cmuxRowClosedEvent } from "./takeoverClose.js";
import { closePredecessorBoardRow } from "./takeoverRow.js";

/**
 * Every effect the directed takeover takes once gated, in the order it takes them — a seam so the order and each
 * failure's consequence are tested with plain fakes.
 */
export interface DirectedTakeoverEffects {
  /** Write the pin record naming the app successor, or say why it would not write. */
  readonly recordAppPin: () => Result<void, string>;
  /** Unpin this workspace in cmux. */
  readonly unpinSelf: () => Promise<Result<void, string>>;
  /** Close this chair's board row: the step's line, or the error line with its repair command. */
  readonly closeBoardRow: () => Result<string, string>;
  /** Append the event closing this chair's ledger row. */
  readonly closeLedgerRow: () => Result<void, string>;
  /** Release the supervisor-pin lock, attempted once; false when the release failed and the lock may still stand. */
  readonly releaseLock: () => boolean;
  /** Force-close this workspace, which ends this process when it lands. */
  readonly closeSelf: () => Promise<Result<void, string>>;
  /** Print one progress line. */
  readonly out: (options: { line: string }) => void;
  /** Print one error line. */
  readonly error: (options: { line: string }) => void;
}

/**
 * Every write before the self-close, stopping at the first that fails.
 *
 * @returns the error line that stops the move, or `undefined` once every write landed
 */
async function writeBeforeSelfClose({
  effects,
  appLabel,
  selfRef,
}: {
  effects: DirectedTakeoverEffects;
  appLabel: string;
  selfRef: string;
}): Promise<string | undefined> {
  const recorded = effects.recordAppPin();
  if (recorded.isErr()) {
    return `cmux takeover: the supervisor pin record would not write (${recorded.error}), so nothing moved — the record still names this session`;
  }
  effects.out({ line: `cmux takeover: step 4/6 — recorded ${appLabel} as the supervisor` });
  const unpinned = await effects.unpinSelf();
  if (unpinned.isErr()) {
    return (
      `cmux takeover: the record names ${appLabel}, which holds the seat, but the unpin failed (${unpinned.error}), ` +
      `so ${selfRef} is a legacy predecessor workspace still running with a stale pin that names nobody — unpin it ` +
      `with \`slopweaver cmux unpin\` and close it with \`slopweaver cmux close ${selfRef}\``
    );
  }
  effects.out({ line: `cmux takeover: step 4/6 — unpinned ${selfRef}` });
  const board = effects.closeBoardRow();
  if (board.isErr()) {
    return `${board.error}. ${selfRef} stays open to repair it from`;
  }
  effects.out({ line: board.value });
  const ledger = effects.closeLedgerRow();
  if (ledger.isErr()) {
    return (
      `cmux takeover: ${selfRef}'s ledger row was NOT closed (${ledger.error}); it stays open with its tab — ` +
      `close both with \`slopweaver cmux close ${selfRef}\``
    );
  }
  return undefined;
}

/**
 * The gated writes, in collision-first order, then the self-close. Every stop releases the lock and leaves the app
 * record in place once it is written.
 *
 * @param effects the effects, in production the real record, cmux, board, ledger and lock
 * @param appLabel the successor's `app:<id>`
 * @param selfRef this workspace's ref, for the printed lines
 * @returns the process exit code, when this process survives to return one
 */
export async function performDirectedTakeover({
  effects,
  appLabel,
  selfRef,
}: {
  effects: DirectedTakeoverEffects;
  appLabel: string;
  selfRef: string;
}): Promise<number> {
  const stopped = await writeBeforeSelfClose({ appLabel, effects, selfRef });
  if (stopped !== undefined) {
    effects.error({ line: stopped });
    effects.releaseLock();
    return EXIT_ERROR;
  }
  effects.out({
    line: `cmux takeover: step 5/6 — closing ${selfRef}, this workspace, last; the seat is on ${appLabel}`,
  });
  if (!effects.releaseLock()) {
    effects.error({
      line:
        `cmux takeover: the seat is on ${appLabel}, but the supervisor-pin lock did not release, so ${selfRef} ` +
        `stays open rather than close while holding it — clear the lock, then \`slopweaver cmux close ${selfRef}\``,
    });
    return EXIT_ERROR;
  }
  const closed = await effects.closeSelf();
  if (closed.isErr()) {
    effects.error({
      line: `cmux takeover: ${selfRef} NOT closed (${closed.error}); close it with \`slopweaver cmux close ${selfRef}\``,
    });
    return EXIT_ERROR;
  }
  return EXIT_OK;
}

/**
 * The production effects: the real pin record, cmux, board, ledger and lock.
 *
 * @param client the takeover's cmux connection, of which only the unpin and the close are used
 * @param home the state home everything is recorded under
 * @param releaseLock releases the supervisor-pin lock, once, answering whether it really released
 * @param self this chair: its workspace, its slug and its ledger row with the recorded ref
 * @param successor the app session taking the seat and the visible session inside it
 * @returns the effects
 */
export function productionDirectedEffects({
  client,
  home,
  releaseLock,
  self,
  successor,
}: {
  client: Pick<CmuxHostSurface, "closeWorkspace" | "unpinWorkspace">;
  home: string;
  releaseLock: () => boolean;
  self: {
    readonly workspaceId: string;
    readonly slug: string;
    readonly row: SessionItem & { readonly workspaceRef: string };
  };
  successor: { readonly appSessionId: string; readonly session: VisibleSupervisorSession };
}): DirectedTakeoverEffects {
  const appLabel = appPinLabel({ appSessionId: successor.appSessionId });
  return {
    closeBoardRow: () => closePredecessorBoardRow({ home, predecessorSlug: self.slug, successorLabel: appLabel }),
    closeLedgerRow: () => {
      try {
        appendSessionEvent({ event: cmuxRowClosedEvent({ nowIso: new Date().toISOString(), row: self.row }), home });
        return ok(undefined);
      } catch (cause: unknown) {
        return err(String(cause));
      }
    },
    closeSelf: async () =>
      (await client.closeWorkspace({ force: true, workspaceId: self.workspaceId })).mapErr((e) => e.message),
    error: ({ line }) => {
      logger.error({ msg: line });
    },
    out: ({ line }) => {
      logger.out({ line });
    },
    recordAppPin: () =>
      recordAppSupervisorPin({
        appSessionId: successor.appSessionId,
        home,
        nowIso: new Date().toISOString(),
        session: successor.session,
      }),
    releaseLock,
    unpinSelf: async () => (await client.unpinWorkspace({ workspaceId: self.workspaceId })).mapErr((e) => e.message),
  };
}
