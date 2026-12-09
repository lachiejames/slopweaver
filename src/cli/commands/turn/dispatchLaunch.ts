/**
 * `turn dispatch`'s fresh-tier LAUNCH: open the watched session through `executeTier`, and when it did not reach a
 * working session, record the failure by how far it got and print the refusal. `./dispatchFreshSession.ts` resolves
 * what the launch needs before it, and proves the recorded session holds a host after it.
 */
import type { VisibleSessionPlan } from "../../../cmux/plan.js";
import type { Result } from "../../../lib/result.js";
import type { AskLedgerError } from "../../../live/ask/errors.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import type { FailedEvent } from "../../../live/ask/lifecycleEvents.js";
import { appendAskLifecycleEvent } from "../../../live/ask/store.js";
import type { FreshSessionLaunched, FreshSessionLaunchFailure } from "../../../live/turn/freshSession.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import { executeTier, type FreshVisibleSessionRef, sessionWhere, type TierDeps } from "../../../live/turn/tier.js";
import type { HarnessName } from "../../../sessionHarness/harnessName.js";
import { launchLeftSessionOpen } from "../../../sessionHarness/launch.js";
import { EXIT_ERROR } from "../../exitCodes.js";
import { refuse } from "./core.js";
import { recordDispatchNeverLanded, recordDispatchUnwitnessed } from "./dispatchFreshRecords.js";
import { type TurnCommandError, TurnCommandErrors, turnCommandErrorLines } from "./errors.js";
import { launchTurnSession } from "./turnSessionHost.js";

/**
 * A `TierDeps.subagent`/`.launchVisibleSession` that must never actually be called from a given path.
 *
 * @param what which `TierDeps` field this is standing in for, named in the rejection if it's ever invoked
 * @returns a function that always rejects, for a `TierDeps` field this dispatch path never exercises
 */
export function neverCalled({ what }: { what: string }): () => Promise<never> {
  return () => Promise.reject(new Error(`${what} should never be called from this dispatch path`));
}

/** What the fresh tier's one launch came to: the session it opened, or the exit code its refusal already printed. */
type FreshLaunchInterpretation =
  | { readonly kind: "launched"; readonly launched: FreshSessionLaunched }
  | { readonly kind: "refused"; readonly code: number };

/**
 * Launch the fresh session through `executeTier` and interpret what came back.
 *
 * A launch that failed is told apart by how far it got, because each point leaves a different record standing:
 *
 * - **Before the record** (the boot failed, or the record could not be written): nothing claims a dispatch, so
 *   the ask is recorded `failed`, exactly as before.
 * - **After the record, the pickup still typed or unproven** (`launchLeftSessionOpen`): the line WAS sent into a
 *   live seat, so ending the dispatch would free the ask for a second worker beside one that may be running it —
 *   recorded `dispatch-unwitnessed`.
 * - **After the record, the pickup refused**: the record claims a dispatch that never landed, so it is corrected
 *   to `dispatch-failed`.
 *
 * @returns the opened session and its delivery, or the exit code of the refusal this already printed
 */
export async function launchAndInterpret({
  askIdentity,
  beforeDelivery,
  briefPath,
  harness,
  home,
  leaseExpiresAt,
  plan,
  stores,
}: {
  askIdentity: AskIdentity;
  beforeDelivery: (options: { readonly session: FreshVisibleSessionRef }) => Promise<Result<void, string>>;
  briefPath: string;
  harness: HarnessName;
  home: string;
  leaseExpiresAt: string;
  plan: VisibleSessionPlan;
  stores: TurnStores;
}): Promise<FreshLaunchInterpretation> {
  const seen: LaunchSeen = { launch: undefined };
  const result = await executeTier({
    deps: freshLaunchDeps({ beforeDelivery, harness, home, plan, seen }),
    request: { ask: askIdentity, briefPath, kind: "fresh-visible-session", leaseExpiresAt },
  });
  if (result.kind === "lease-expired") {
    return refusedWith({ error: TurnCommandErrors.dispatchInvariantBroken({ kind: "expired-lease" }) });
  }
  const launch = seen.launch;
  if (result.kind === "failed" && launch?.isErr() === true) {
    return { code: await recordLaunchFailure({ askIdentity, failed: launch.error, home, stores }), kind: "refused" };
  }
  if (result.kind === "failed") {
    const appended = await appendAskLifecycleEvent({
      asks: stores.askLedgers.asks,
      event: failedEvent({ askIdentity, reason: result.reason }),
      home,
    });
    return refusedWith({ error: withUnrecorded({ reasons: [result.reason], recorded: appended }) });
  }
  if (result.kind !== "dispatched" || launch === undefined || launch.isErr()) {
    return refusedWith({ error: TurnCommandErrors.dispatchInvariantBroken({ kind: "wrong-tier" }) });
  }
  return { kind: "launched", launched: launch.value };
}

/** Where the fresh tier's one launch leaves what it came to, so the caller can tell how far a failure got. */
interface LaunchSeen {
  launch: Result<FreshSessionLaunched, FreshSessionLaunchFailure> | undefined;
}

/**
 * The `TierDeps` the fresh tier launches through: a real watched session on `harness`, its full outcome kept in
 * `seen` — `executeTier` only carries the reason, and {@link launchAndInterpret} needs how far the launch got.
 *
 * @param beforeDelivery the durable record write the launcher runs before the pickup is sent
 * @param harness where the worker opens
 * @param home the resolved state home
 * @param plan the session's plan
 * @param seen where the launch's full outcome is kept
 * @returns the tier dependencies, with the subagent arm refusing
 */
function freshLaunchDeps({
  beforeDelivery,
  harness,
  home,
  plan,
  seen,
}: {
  beforeDelivery: (options: { readonly session: FreshVisibleSessionRef }) => Promise<Result<void, string>>;
  harness: HarnessName;
  home: string;
  plan: VisibleSessionPlan;
  seen: LaunchSeen;
}): TierDeps {
  return {
    launchVisibleSession: async () => {
      const launch = await launchTurnSession({ beforeDelivery, harness, home, launchVerb: "turn dispatch", plan });
      seen.launch = launch;
      if (launch.isErr()) {
        return { reason: launch.error.failure.message };
      }
      return { session: launch.value.session };
    },
    nowIso: () => new Date().toISOString(),
    subagent: neverCalled({ what: "subagent" }),
  };
}

/**
 * The ask's `failed` lifecycle event, stamped now.
 *
 * @param reason why the launch failed, carried on the event
 * @returns the event to append
 */
function failedEvent({ askIdentity, reason }: { askIdentity: AskIdentity; reason: string }): FailedEvent {
  return { ...askIdentity, kind: "failed", reason, tsIso: new Date().toISOString() };
}

/**
 * Print a refusal and answer its exit code.
 *
 * @param error the refusal to print
 * @returns the refused interpretation, carrying the exit code the printed refusal ends in
 */
function refusedWith({ error }: { error: TurnCommandError }): {
  readonly kind: "refused";
  readonly code: number;
} {
  return { code: refuse({ code: EXIT_ERROR, errors: turnCommandErrorLines({ error }) }), kind: "refused" };
}

/**
 * Record a failed launch by how far it got (see {@link launchAndInterpret}), and print its refusal.
 *
 * @param askIdentity the ask being dispatched
 * @param failed the failure, the session it had prepared, and whether its record was written
 * @param home the resolved state home
 * @param stores the turn stores the failure is recorded in
 * @returns the exit code of the refusal printed
 */
async function recordLaunchFailure({
  askIdentity,
  failed,
  home,
  stores,
}: {
  askIdentity: AskIdentity;
  failed: FreshSessionLaunchFailure;
  home: string;
  stores: TurnStores;
}): Promise<number> {
  const { failure, prepared, recorded } = failed;
  if (!recorded || prepared === undefined) {
    const appended = await appendAskLifecycleEvent({
      asks: stores.askLedgers.asks,
      event: failedEvent({ askIdentity, reason: failure.message }),
      home,
    });
    return refusedWith({ error: withUnrecorded({ reasons: [failure.message], recorded: appended }) }).code;
  }
  const unsent = `the pickup command was not delivered: ${failure.message}`;
  if (launchLeftSessionOpen({ failure })) {
    const appended = await recordDispatchUnwitnessed({ askIdentity, home, session: prepared, stores });
    return appended.isErr()
      ? refusedWith({ error: withUnrecorded({ reasons: [unsent], recorded: appended }) }).code
      : refusedWith({ error: TurnCommandErrors.workerPickupUnsent({ cause: failure.message }) }).code;
  }
  const appended = await recordDispatchNeverLanded({
    askIdentity,
    home,
    reason: `the pickup command was not delivered into ${sessionWhere({ session: prepared })}`,
    stores,
  });
  return appended.isErr()
    ? refusedWith({ error: withUnrecorded({ reasons: [unsent], recorded: appended }) }).code
    : refusedWith({ error: TurnCommandErrors.workerPickupUnsent({ cause: failure.message }) }).code;
}

/**
 * The refusal for a failure, naming the ask-ledger append that could not record it when that failed too.
 *
 * @param reasons the failure's own lines
 * @param recorded the append's outcome
 * @returns the refusal
 */
function withUnrecorded({
  reasons,
  recorded,
}: {
  reasons: readonly string[];
  recorded: Result<void, AskLedgerError>;
}): TurnCommandError {
  const unrecorded = recorded.isErr() ? [`and it was not recorded: ${recorded.error.message}`] : [];
  return TurnCommandErrors.upstreamRefused({ reasons: [...reasons, ...unrecorded] });
}
