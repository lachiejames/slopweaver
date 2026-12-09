/**
 * ONE dispatched ask, swept: read its live screen, reconcile an unwitnessed dispatch, decide the finding, keep its
 * reaction honest, and act on what was found. `./dispatchSweep.ts` runs the whole sweep — its two passes, the
 * entrance gate and the summary — and hands each dispatched ask to {@link sweepOne}; that file's header carries
 * the measurements both halves answer to.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskLifecycle, DispatchedEvent } from "../../../live/ask/lifecycle.js";
import type { ProcessSnapshot } from "../../../live/standing/inspect.js";
import {
  type FreshDispatchRecord,
  type SweepAction,
  sweepDecision,
  terminalSweepAction,
} from "../../../live/turn/dispatch.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import { reviewPostureOf } from "../../../live/turn/reviewPosture.js";
import type { VisibleSessionTruthCheck } from "../../../live/turn/sessionTruth.js";
import type { SweepCounts } from "../../../live/turn/sweepSummary.js";
import type { FreshVisibleSessionRef } from "../../../live/turn/tier.js";
import { readCurrentGenerationTurnMarker } from "../../../live/turn/turnMarkerStore.js";
import type { TurnStoreError } from "../../../live/turn/turnRecordErrors.js";
import { settleSweptTerminal } from "./abandoned.js";
import type { LiveScreenRead } from "./liveScreenRead.js";
import { assertAskReaction, type ReactionAssertDeps, reactionAssertionLine } from "./reactionAssert.js";
import { type ReviewerSweepDeps, reconcileStrandedReviewer } from "./reviewSurface.js";
import { readySweepLine } from "./sweepLines.js";
import { reportStillWorking } from "./sweepStillWorking.js";
import { readyWorkerAlivePastLease, reconcileUnwitnessedDispatch } from "./sweepWorkerEvidence.js";

/**
 * The effects `./dispatchSweep.ts`'s `sweepDispatchedAsks` needs, injected so a test can drive the sweep without a
 * live cmux binary. Deliberately no spawn/relaunch capability — a sweep only ever reports what it finds, and this
 * type makes "no way to launch anything" a fact the type system can check rather than a convention the function
 * body happens to follow. `freshScreenRead` carries the FULL live read (raw screen + record), not just the
 * classified truth, because `pushLiveChecklistDetail`'s live in-flight-step display needs the raw screen text
 * too — narrowing it to just `FreshScreenTruth` would have no way to express that need.
 */
export interface DispatchSweepDeps {
  readonly nowIso: () => string;
  readonly freshScreenRead: (input: {
    entry: AskLifecycle;
    home: string;
    stores: TurnStores;
  }) => Promise<Result<(LiveScreenRead & { readonly record: FreshDispatchRecord }) | undefined, TurnStoreError>>;
  /**
   * The recorded session's harness's own record of the last message it accepted (cmux's
   * `latest_submitted_message` for a workspace) — the surface a queued pickup command actually reaches, and
   * therefore the only one that can reconcile a `dispatch-unwitnessed` ask. Separate from `freshScreenRead`
   * because it is exactly NOT the rendering: the screen is where the false negative this whole state exists for
   * lives.
   */
  readonly latestSubmittedMessage: (input: { session: FreshVisibleSessionRef }) => Promise<string | undefined>;
  /**
   * Whether a dispatch's recorded session still holds a running host, on the harness it names — asked ONLY for
   * a `ready` truth already past its lease, the one case where a live worker is the reprieve `sweepDecision`
   * weighs. A durable `ready` marker is read without a harness on purpose (`./liveScreenRead.ts`), so this is the
   * sole liveness read a ready ask ever gets, and it costs nothing on the ordinary path.
   */
  readonly workerTruth: VisibleSessionTruthCheck;
  /**
   * The reviewer half of that same delivery record, plus the Enter a typed-unsent pickup wants. Kept as its
   * own pair rather than folded into `latestSubmittedMessage` because the reviewer's evidence is TWO
   * readings — cmux's record and the surface's screen — and the decision built on it refuses to act on
   * either alone (`../../../live/turn/reviewDelivery.ts`).
   */
  readonly reviewer: ReviewerSweepDeps;
  /**
   * One reading of the process table, for deciding whether a dispatch's own `turn watch` ticker is running.
   *
   * An effect rather than a direct call so the DECISION (`./sweepCardStale.ts`'s `tickerMissingClause`) stays pure, and read
   * ONCE per sweep by the wiring in `./dispatch.ts` rather than once per ask — `ps -ax` is not free, and
   * every ask in one sweep is judged against one instant of the table anyway.
   */
  readonly processSnapshot: () => ProcessSnapshot;
  /**
   * The Slack reaction read and convergence the per-tick assertion runs through, absent when this home has
   * no bot token — in which case the assertion reports what it could not check rather than claiming a match.
   *
   * Injected for the same reason every other field here is: it keeps `sweepOne`'s own regression test off
   * the network, and it is a WRITE, so leaving it as a dep rather than reaching for
   * `makeSlackWriteTransport` inside the sweep keeps this interface's claim about what the sweep can reach
   * checkable rather than aspirational.
   */
  readonly reaction: ReactionAssertDeps | undefined;
  readonly writeLine: (input: { line: string }) => void;
}

/**
 * Read the review posture and the ready worker's liveness, then ask {@link sweepDecision} what this one
 * dispatched entry's sweep finding is — split out of {@link sweepOne} to keep that function under the line cap.
 *
 * @returns the finding the sweep reached for the entry, or the store's refusal of the review posture
 */
async function decideSweepAction({
  deps,
  dispatched,
  entry,
  home,
  nowIso,
  read,
  stores,
}: {
  deps: DispatchSweepDeps;
  dispatched: DispatchedEvent;
  entry: AskLifecycle;
  home: string;
  nowIso: string;
  read: (LiveScreenRead & { readonly record: FreshDispatchRecord }) | undefined;
  stores: TurnStores;
}): Promise<Result<SweepAction, TurnStoreError>> {
  const review = await reviewPostureOf({
    askIdentity: entry,
    home,
    postedDigest: entry.firstAnswer?.answerDigest,
    turnRecords: stores.turnRecords,
  });
  if (review.isErr()) {
    return err(review.error);
  }
  const firstAnswer = entry.firstAnswer;
  const readyWorkerAlive = await readyWorkerAlivePastLease({ deps, dispatched, firstAnswer, nowIso, read });
  return ok(
    sweepDecision({
      ask: entry,
      dispatched,
      firstAnswer,
      nowIso,
      readyWorkerAlive,
      review: review.value,
      screenTruth: read?.truth,
    }),
  );
}

/**
 * One DISPATCHED entry's sweep action, applied. An entry with no active dispatch never reaches here;
 * `settleUndispatched` has already reported it in the sweep's earlier pass.
 *
 * @param counts the sweep's counters, incremented in place for whatever this entry came to
 * @param deps the sweep's effects
 * @param entry the dispatched ask being swept
 * @param nowIso the sweep's judged instant
 * @param stores the turn stores every record judged here is read from
 * @returns nothing, or the first store refusal, which stops the sweep
 */
export async function sweepOne({
  counts,
  deps,
  entry,
  home,
  nowIso,
  stores,
}: {
  counts: SweepCounts;
  deps: DispatchSweepDeps;
  entry: AskLifecycle;
  home: string;
  nowIso: string;
  stores: TurnStores;
}): Promise<Result<void, TurnStoreError>> {
  // `activeDispatch`, never `state === "dispatched"`: the fold's `state` is the NEWEST event's kind, so an
  // observation appended over a live dispatch — a recovery re-capture's `captured`/`checklist-posted` — used
  // to take the ask out of this loop entirely and with it every terminal, lease expiry and death this sweep
  // is here to catch. Measured; see `../../../live/ask/lifecycle.ts#AskLifecycle.activeDispatch`.
  //
  // Never `undefined` here: `sweepDispatchedAsks` routes an entry with no active dispatch to
  // `settleUndispatched` in its own earlier pass, so that the unrouted findings print first. The local
  // binding stays because every call below reads a dispatch's own fields.
  const dispatched: DispatchedEvent | undefined = entry.activeDispatch;
  if (dispatched === undefined) {
    return ok(undefined);
  }
  const screen =
    dispatched.tier === "fresh-visible-session" ? await deps.freshScreenRead({ entry, home, stores }) : ok(undefined);
  if (screen.isErr()) {
    return err(screen.error);
  }
  const read = screen.value;
  const witnessed = await reconcileUnwitnessedDispatch({
    asks: stores.askLedgers.asks,
    deps,
    entry,
    home,
    nowIso,
    record: read?.record,
  });
  if (witnessed.isErr()) {
    return err(witnessed.error);
  }
  const action = await decideSweepAction({ deps, dispatched, entry, home, nowIso, read, stores });
  if (action.isErr()) {
    return err(action.error);
  }
  await assertReactionUnlessTerminal({ action: action.value, deps, entry, home });
  return actOnSweepFinding({ action: action.value, counts, deps, dispatched, entry, home, nowIso, read, stores });
}

/**
 * Check one still-live ask's tagged reaction against its own state, converge it when they disagree, and say
 * so — the per-tick half of the phantom-reaction fix.
 *
 * **A TERMINAL finding is skipped, and the gate is `terminalSweepAction` for exactly the reason
 * {@link actOnSweepFinding}'s own routing uses it**: a terminal arm is about to settle this ask's reaction
 * itself through `settleSweptTerminal`, so asserting first would converge the message to `working` one call
 * before the sweep converged it to an ending — two writes that disagree, which is the class
 * `../../../live/turn/lifecycleReactions.ts` exists to end.
 *
 * `../../../live/turn/reactionState.ts` carries the measurement: the dispatch path is what puts the capture
 * emoji back when a worker self-recovers, and this is what catches every other way the message and the
 * ledger can come apart — a converge that was written and lost, a re-dispatch by an older binary, an
 * operator's own `reactions.remove`. `./reactionAssert.ts` says why the check asks Slack rather than the
 * event log. A healthy ask prints nothing, so a sweep's output is unchanged for every message that is
 * already telling the truth.
 *
 * @param action the finding this tick reached for the ask
 * @param deps the sweep's effects, carrying the reaction read/write or `undefined` with no bot token
 * @param entry the ask being swept
 * @param home the resolved state home, for the configured emoji names
 */
async function assertReactionUnlessTerminal({
  action,
  deps,
  entry,
  home,
}: {
  action: SweepAction;
  deps: DispatchSweepDeps;
  entry: AskLifecycle;
  home: string;
}): Promise<void> {
  if (terminalSweepAction({ action }) !== undefined) {
    return;
  }
  const assertion = await assertAskReaction({ deps: deps.reaction, entry, home });
  const line = reactionAssertionLine({ askIdentity: entry, assertion });
  if (line !== undefined) {
    deps.writeLine({ line });
  }
}

/**
 * Act on the finding {@link sweepDecision} reached for one dispatched ask — report it, and for a terminal one
 * settle it. Split out of {@link sweepOne} to keep that function under the line cap; the split is where the
 * READ ends and the response begins, so everything above it is state-gathering and everything here is what
 * the sweep says and does about what it found.
 *
 * The routing is on {@link terminalSweepAction}, never on "anything that is not still-working". That is the
 * whole fix: `lease-held` is a WORKING finding whose own meaning is that a reviewer is
 * mid-verdict or a clean verdict is already written, and routing it into {@link settleSweptTerminal} — whose
 * first act releases the ask's reviewer — closed one inline re-answer's reviewer on five consecutive laps.
 */
async function actOnSweepFinding({
  action,
  counts,
  deps,
  dispatched,
  entry,
  home,
  nowIso,
  read,
  stores,
}: {
  action: SweepAction;
  counts: SweepCounts;
  deps: DispatchSweepDeps;
  dispatched: DispatchedEvent;
  entry: AskLifecycle;
  home: string;
  nowIso: string;
  read: (LiveScreenRead & { readonly record: FreshDispatchRecord }) | undefined;
  stores: TurnStores;
}): Promise<Result<void, TurnStoreError>> {
  if (action.kind === "ready") {
    const marker = await readCurrentGenerationTurnMarker({ askIdentity: entry, home, stores });
    if (marker.isErr()) {
      return err(marker.error);
    }
    deps.writeLine({ line: readySweepLine({ answerPath: action.answerPath, entry, marker: marker.value, nowIso }) });
    counts.ready++;
    return ok(undefined);
  }
  const terminal = terminalSweepAction({ action });
  if (terminal !== undefined) {
    await settleSweptTerminal({
      action: terminal,
      counters: {
        onExpired: () => counts.expired++,
        onFailed: () => counts.failed++,
        onPhantom: () => counts.phantom++,
      },
      dispatched,
      entry,
      home,
      nowIso,
      stores,
      writeLine: deps.writeLine,
    });
    return ok(undefined);
  }
  if (action.kind === "lease-held") {
    // Reported, then FALLEN THROUGH into the still-working tail rather than returned from. A held lease means
    // a reviewer is mid-verdict or a clean verdict is already written, so this ask is the one that most needs
    // `reconcileStrandedReviewer` below — the reviewer whose pickup was typed and never submitted is exactly
    // the stranded-reviewer measurement in `./dispatchSweep.ts`'s header. Routing must not return early and reap.
    deps.writeLine({ line: `lease held open (not expired): ${entry.channel}/${entry.messageTs} — ${action.because}` });
  }
  return reportWorking({ counts, deps, entry, home, nowIso, read, stores });
}

/**
 * The still-working tail of {@link actOnSweepFinding}: push the live checklist detail when the screen was read,
 * reconcile a stranded reviewer, and count the ask as working.
 *
 * @param counts the sweep's counters, incremented in place
 * @param read the live screen read, `undefined` for a tier with no screen
 * @returns nothing, or the store's refusal of the checklist push
 */
async function reportWorking({
  counts,
  deps,
  entry,
  home,
  nowIso,
  read,
  stores,
}: {
  counts: SweepCounts;
  deps: DispatchSweepDeps;
  entry: AskLifecycle;
  home: string;
  nowIso: string;
  read: (LiveScreenRead & { readonly record: FreshDispatchRecord }) | undefined;
  stores: TurnStores;
}): Promise<Result<void, TurnStoreError>> {
  if (read !== undefined) {
    const onChecklistUpdateFailed = (): number => counts.checklistUpdateFailed++;
    const reported = await reportStillWorking({ deps, entry, home, nowIso, onChecklistUpdateFailed, read, stores });
    if (reported.isErr()) {
      return err(reported.error);
    }
  }
  await reconcileStrandedReviewer({
    askIdentity: entry,
    deps: deps.reviewer,
    home,
    nowIso,
    turnRecords: stores.turnRecords,
    writeLine: deps.writeLine,
  });
  counts.working++;
  return ok(undefined);
}
