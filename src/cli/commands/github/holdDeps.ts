/**
 * The merge hold's injectable edges, and the shared LOOK at the hold every landing verb reads — `github hold`,
 * `github merge`, `github enqueue` and `github push`. A leaf: it imports nothing from `./holdRun.ts`, which is the
 * `github hold` / `github release` verb shell built on top of it.
 *
 * ## Nothing polls a hold — somebody LOOKS at it
 *
 * There is no timer here and no resident process. A hold crosses its staleness threshold silently, and the
 * warning reaches the supervisor stream the first time any surface reads the hold past that point:
 * `github hold --status`, which the supervisor's own sweep runs every tick, a `github merge` or
 * `github enqueue` the hold refuses, or a `github push` whose `base-moved` refusal reads the hold to say
 * which lap to run next. {@link noteStaleHolds} is that observation, shared by all four so they can never
 * disagree about when a hold has stood too long.
 *
 * ## Read, decide, one compare-and-set — and the warning only once the write landed
 *
 * The hold is one store row (`outbound/github/mergeHoldStore.ts`). An observation reads it with its revision,
 * marks every newly stale hold (`markStaleHolds`, pure) and writes the marked set back pinned to that revision.
 * Only a write that LANDED publishes its warnings, so two readers racing over one stale hold publish one warning:
 * the loser's compare-and-set is refused, and it says re-run rather than retrying.
 *
 * ## Every transition is journalled, and the journal is a RECORD rather than a lever
 *
 * `held`, `released` and `stale` each append one row to the `github-hold-ledger` ledger
 * (`outbound/github/holdLedger.ts`) as well as publishing to the supervisor stream, so a hold's duration survives
 * the release that deletes it from the document. A journal append or a stream publish that fails is narrated and
 * swallowed on every path: the caller was placing, releasing or refusing something, and failing THAT because an
 * audit write did not land would be strictly worse than carrying on with an incomplete record.
 */
import type { SupervisorEvent } from "../../../events/event.js";
import { publishSupervisorEvent, type SupervisorEventPort, supervisorEventPort } from "../../../events/store.js";
import { currentSessionId } from "../../../handover/runOwner.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { defaultSessionsDir, discoverSessions } from "../../../measurement/sessions.js";
import type { Measured } from "../../../measurement/status.js";
import { type HoldLedgerKind, holdLedgerRow } from "../../../outbound/github/holdLedger.js";
import { type HoldLedgerPort, holdLedgerPort } from "../../../outbound/github/holdLedgerStore.js";
import {
  type BaseMovedLane,
  holdFor,
  type MergeHold,
  markStaleHolds,
  type OwedStaleWarning,
} from "../../../outbound/github/mergeHold.js";
import type { MergeHoldStoreError } from "../../../outbound/github/mergeHoldErrors.js";
import { type MergeHoldPort, mergeHoldPort } from "../../../outbound/github/mergeHoldStore.js";
import { holderLiveness } from "./holdCore.js";

/** The injectable edges. A test supplies in-memory ports and plain functions; nothing here is a mock. */
export interface MergeHoldDeps {
  /** The hold register: read with its revision, replaced by compare-and-set. */
  readonly holds: MergeHoldPort;
  /** The hold journal: one row per transition. */
  readonly holdLedger: HoldLedgerPort;
  /** The supervisor stream every transition is published to. */
  readonly events: SupervisorEventPort;
  readonly nowIso: () => string;
  /** This visible session's id, for the `holder` field. */
  readonly sessionId: () => string | undefined;
  /** Whether a holding session is still live, or why that could not be measured. */
  readonly holderLive: (args: { holder: string }) => Measured<boolean>;
  readonly out: (args: { line: string }) => void;
}

/**
 * The production edges.
 *
 * @returns the real hold register, hold journal, supervisor stream, clock, session id and output sink
 */
export function productionMergeHoldDeps(): MergeHoldDeps {
  return {
    events: supervisorEventPort(),
    holdLedger: holdLedgerPort(),
    holderLive: ({ holder }) =>
      holderLiveness({ holder, roster: discoverSessions({ sessionsDir: defaultSessionsDir() }) }),
    holds: mergeHoldPort(),
    nowIso: () => new Date().toISOString(),
    out: ({ line }) => {
      logger.out({ line });
    },
    sessionId: () => currentSessionId({ env: process.env }),
  };
}

/**
 * Publish one hold event to the supervisor stream, narrating rather than failing when it does not land.
 *
 * The narration goes to stderr, never through `out`, so a `--json` report on stdout stays one document.
 *
 * @param deps the injectable edges
 * @param event the event to publish
 * @param home the state home whose stream it goes to
 */
export async function publishHoldEvent({
  deps,
  event,
  home,
}: {
  deps: MergeHoldDeps;
  event: SupervisorEvent;
  home: string;
}): Promise<void> {
  const failure = await publishSupervisorEvent({ event, events: deps.events, home });
  if (failure !== undefined) {
    logger.warn({ msg: `supervisor stream: ${failure}` });
  }
}

/**
 * Append one transition to the hold journal, narrating rather than failing when the append does not land.
 *
 * Swallowed for the reason this file's header gives: every caller is doing something else — placing,
 * releasing, or refusing a merge — and an audit write is not worth failing that for. The warning is printed
 * so an incomplete journal is visible rather than silent.
 *
 * @param deps the injectable edges
 * @param hold the hold this transition is about
 * @param home the state home the journal belongs to
 * @param kind which transition
 * @param nowIso when it happened
 * @param sha the landed commit, on a release that knows one
 */
export async function journal({
  deps,
  hold,
  home,
  kind,
  nowIso,
  sha,
}: {
  deps: MergeHoldDeps;
  hold: MergeHold;
  home: string;
  kind: HoldLedgerKind;
  nowIso: string;
  sha?: string | undefined;
}): Promise<void> {
  const appended = await deps.holdLedger.append({ home, row: holdLedgerRow({ hold, kind, nowIso, sha }) });
  if (appended.isErr()) {
    deps.out({ line: `warning: ${appended.error.message}` });
  }
}

/** The holds as read and marked, the revision they were read at, and the stale warnings their write owes. */
export interface NotedHolds {
  /** Every standing hold, each newly stale one already marked as warned. */
  readonly holds: readonly MergeHold[];
  /** The revision the read saw; a write pins to it. */
  readonly revision: number | undefined;
  /** The warnings a landed write of {@link holds} owes, in hold order. */
  readonly owed: readonly OwedStaleWarning[];
  /** The instant the staleness was judged at, which the warnings and their journal rows carry. */
  readonly nowIso: string;
}

/**
 * Read the holds and mark the newly stale ones, writing nothing yet.
 *
 * @param deps the injectable edges
 * @param home the state home holding the register
 * @returns the marked holds and what their write owes, or the refusal
 */
export async function readNotedHolds({
  deps,
  home,
}: {
  deps: MergeHoldDeps;
  home: string;
}): Promise<Result<NotedHolds, MergeHoldStoreError>> {
  const read = await deps.holds.read({ home });
  if (read.isErr()) {
    return err(read.error);
  }
  const nowIso = deps.nowIso();
  const marked = markStaleHolds({ holds: read.value.holds, nowIso });
  return ok({ holds: marked.holds, nowIso, owed: marked.owed, revision: read.value.revision });
}

/**
 * Write a set of holds pinned to the revision `noted` was read at, then — only once that write landed — publish and
 * journal every stale warning it owes.
 *
 * @param deps the injectable edges
 * @param home the state home holding the register
 * @param noted the read this write is judged against
 * @param holds the holds that should stand after this write
 * @returns nothing once written, or the refusal — a revision conflict among them, never retried
 */
export async function commitNotedHolds({
  deps,
  home,
  noted,
  holds,
}: {
  deps: MergeHoldDeps;
  home: string;
  noted: NotedHolds;
  holds: readonly MergeHold[];
}): Promise<Result<void, MergeHoldStoreError>> {
  const written = await deps.holds.replace({ expectedRevision: noted.revision, holds, home });
  if (written.isErr()) {
    return err(written.error);
  }
  for (const { event } of noted.owed) {
    await publishHoldEvent({ deps, event, home });
  }
  for (const { hold } of noted.owed) {
    await journal({ deps, hold, home, kind: "stale", nowIso: noted.nowIso });
  }
  return ok(undefined);
}

/**
 * Publish a `stale` warning for every hold that has crossed its threshold without one, and mark them.
 *
 * Called by every surface that reads the hold, which is what makes the warning happen at all — see this file's
 * header. A store refusal is RETURNED, never swallowed: every caller is a landing verb or a report, and a landing
 * verb fails closed on a hold it could not read or mark.
 *
 * @param deps the injectable edges
 * @param home the state home holding the register
 * @returns the holds as they now stand, with any newly-warned ones marked, or the refusal
 */
export async function noteStaleHolds({
  deps,
  home,
}: {
  deps: MergeHoldDeps;
  home: string;
}): Promise<Result<readonly MergeHold[], MergeHoldStoreError>> {
  const noted = await readNotedHolds({ deps, home });
  if (noted.isErr()) {
    return err(noted.error);
  }
  if (noted.value.owed.length === 0) {
    return ok(noted.value.holds);
  }
  const committed = await commitNotedHolds({ deps, holds: noted.value.holds, home, noted: noted.value });
  return committed.isErr() ? err(committed.error) : ok(noted.value.holds);
}

/**
 * The lane a `base-moved` refusal needs to name the lap that lands: this repository's standing hold, if any,
 * plus the clock and session the remedy is written against.
 *
 * It lives beside the hold's other edges rather than in `push`, because reading the hold is a LOOK at it — a
 * stale one warns from here exactly as it does at `hold --status` and at `merge`, and putting the read anywhere
 * else would mean a second copy of that rule.
 *
 * `github push` is not a landing verb, so a hold it could not read does not refuse anything here: the refusal it
 * is already printing then names the queue lane with no hold (`baseMovedRemedy` over `undefined`), and the reason
 * the hold was unreadable is printed as a warning beside it.
 *
 * @param deps injectable hold edges
 * @param home the state home holding the register
 * @param repo the `owner/name` slug whose hold decides the remedy
 * @returns the lane, with `hold` undefined when nothing stands over that repository, or `undefined` when the hold
 *   could not be read
 */
export async function readBaseMovedLane({
  deps,
  home,
  repo,
}: {
  deps: MergeHoldDeps;
  home: string;
  repo: string;
}): Promise<BaseMovedLane | undefined> {
  const holds = await noteStaleHolds({ deps, home });
  if (holds.isErr()) {
    deps.out({ line: `warning: ${holds.error.message}` });
    return undefined;
  }
  return { hold: holdFor({ holds: holds.value, repo }), nowIso: deps.nowIso(), repo, sessionId: deps.sessionId() };
}
