/**
 * `turn dispatch`'s `fresh-visible-session` tier: resolve a durable permalink, launch a real watched session on
 * the `--harness` named (a cmux workspace or a desktop-app session), write its record at the address the harness
 * prepared before its pickup is delivered, and prove the recorded session actually holds a host before this verb
 * reports success.
 *
 * `recordDispatchNeverLanded` is exported because it is also the seam the sweep's own phantom branch shares
 * (`./sweptRecords.ts`'s `recordPhantomDispatch`) and because the regression test that drives the recording half
 * against a real temp home imports it directly — see that test for why.
 */
import { unsetFieldAsNull } from "#lib/absent.js";
import type { VisibleSessionPlan } from "../../../cmux/plan.js";
import { slackBotToken, slackUserToken } from "../../../config.js";
import { makeSlackApi } from "../../../corpus/slack/api.js";
import { resolveSlackReadToken } from "../../../corpus/slack/fetch.js";
import { makeSlackWriteTransport } from "../../../corpus/slack/writeApi.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import type { StartedChecklist } from "../../../live/ask/checklist.js";
import type { AskLedgerError } from "../../../live/ask/errors.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import type { FailedEvent } from "../../../live/ask/lifecycleEvents.js";
import { appendAskLifecycleEvent } from "../../../live/ask/store.js";
import { slackAskPermalink } from "../../../live/slack/permalink.js";
import { askSessionPlan } from "../../../live/turn/askSessionPlan.js";
import { dispatchIdOf, sameSlackWorkspace } from "../../../live/turn/dispatch.js";
import type { FreshSessionLaunched, FreshSessionLaunchFailure } from "../../../live/turn/freshSession.js";
import type { RoutingJudgementInput } from "../../../live/turn/judgement.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import {
  executeTier,
  type FreshVisibleSessionRef,
  type RespondDecision,
  sessionWhere,
  type TierDeps,
} from "../../../live/turn/tier.js";
import type { SlackSelfIdentity } from "../../../outbound/slack/lifecycleGuards.js";
import type { HarnessName } from "../../../sessionHarness/harnessName.js";
import { launchLeftSessionOpen } from "../../../sessionHarness/launch.js";
import { identityRosterPort } from "../../../silver/identityRoster.js";
import type { IdentityRosterError } from "../../../silver/identityRosterErrors.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { refuse } from "./core.js";
import {
  phantomReasonFor,
  recordDispatchNeverLanded,
  recordDispatchUnwitnessed,
  recordFreshDispatch,
} from "./dispatchFreshRecords.js";
import { type TurnCommandError, TurnCommandErrors, turnCommandErrorLines } from "./errors.js";
import { launchTurnSession, realVisibleSessionTruthCheck } from "./turnSessionHost.js";

/**
 * A `TierDeps.subagent`/`.launchVisibleSession` that must never actually be called from a given path.
 *
 * @param what which `TierDeps` field this is standing in for, named in the rejection if it's ever invoked
 * @returns a function that always rejects, for a `TierDeps` field this dispatch path never exercises
 */
export function neverCalled({ what }: { what: string }): () => Promise<never> {
  return () => Promise.reject(new Error(`${what} should never be called from this dispatch path`));
}

/**
 * One side of a workspace mismatch as the refusal names it. `auth.test` may answer without a team id, and the
 * refusal still has to say which side that was.
 *
 * @param identity what `auth.test` reported for one token
 * @returns the team id, or `unknown` when Slack named none
 */
function mismatchTeam({ identity }: { identity: SlackSelfIdentity }): string {
  const teamId = unsetFieldAsNull({ key: "teamId", record: identity });
  if (teamId === null) {
    return "unknown";
  }
  return teamId;
}

/**
 * Resolve the durable permalink a fresh session's dispatch record will carry — real network calls, hardwired
 * rather than injected, matching this exact lane's own established precedent for `productionSpawnDeps()`/
 * `readScreen` (see `./dispatch.ts`'s own header note and `AGENTS.md`'s doctrine on it). Refuses loudly rather
 * than launching a workspace this dispatch could not honestly hand a trustworthy thread pointer to:
 *
 * 1. No bot token configured ⇒ refuse (the bot token is the ask's own captured workspace, the comparison target).
 * 2. No Slack read token configured (user or bot) ⇒ refuse.
 * 3. The read token's workspace and the bot token's workspace disagree ⇒ refuse (P3's cross-workspace finding).
 * 4. `auth.test` cannot resolve a workspace URL for the read token ⇒ refuse.
 *
 * @param askIdentity the exact ask this dispatch is for
 * @param home the resolved state home
 * @returns the built permalink, or every reason it could not be resolved
 */
async function resolveAskPermalinkOrRefuse({
  askIdentity,
  home,
}: {
  askIdentity: AskIdentity;
  home: string;
}): Promise<Result<string, TurnCommandError>> {
  const botToken = slackBotToken({ home });
  if (botToken === undefined) {
    return err(TurnCommandErrors.slackCredentialMissing({ credential: "bot" }));
  }
  const { token: readToken } = resolveSlackReadToken({ botToken, userToken: slackUserToken({ home }) });
  if (readToken === undefined) {
    return err(TurnCommandErrors.slackCredentialMissing({ credential: "read" }));
  }
  const botIdentity = await makeSlackWriteTransport({ home, token: botToken }).whoAmI();
  const readIdentity = await makeSlackWriteTransport({ home, token: readToken }).whoAmI();
  if (!sameSlackWorkspace({ botIdentity, readIdentity })) {
    return err(
      TurnCommandErrors.slackWorkspaceMismatch({
        botTeam: mismatchTeam({ identity: botIdentity }),
        readTeam: mismatchTeam({ identity: readIdentity }),
      }),
    );
  }
  const workspaceUrl = await makeSlackApi({ token: readToken }).workspaceUrl();
  if (workspaceUrl === undefined) {
    return err(TurnCommandErrors.slackWorkspaceUnresolved());
  }
  return ok(slackAskPermalink({ askIdentity, workspaceUrl }));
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
async function launchAndInterpret({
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
  const seen: { launch: Result<FreshSessionLaunched, FreshSessionLaunchFailure> | undefined } = { launch: undefined };
  const deps: TierDeps = {
    launchVisibleSession: async () => {
      const launch = await launchTurnSession({
        beforeDelivery,
        harness,
        home,
        launchVerb: "turn dispatch",
        plan,
      });
      seen.launch = launch;
      if (launch.isErr()) {
        return { reason: launch.error.failure.message };
      }
      return { session: launch.value.session };
    },
    nowIso: () => new Date().toISOString(),
    subagent: neverCalled({ what: "subagent" }),
  };
  const result = await executeTier({
    deps,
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

/** The ask's `failed` lifecycle event, stamped now. */
function failedEvent({ askIdentity, reason }: { askIdentity: AskIdentity; reason: string }): FailedEvent {
  return { ...askIdentity, kind: "failed", reason, tsIso: new Date().toISOString() };
}

/** Print a refusal and answer its exit code. */
function refusedWith({ error }: { error: TurnCommandError }): { readonly kind: "refused"; readonly code: number } {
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

/**
 * Prove the recorded session actually holds a live host, before this verb prints a green line about it.
 *
 * The dispatch half of the phantom fix. A phantom records `dispatch-failed`, because the durable record and the
 * `dispatched` lifecycle event are ALREADY written by the time this runs (the boot-vs-delivery race forces that
 * order) — so a refusal that only printed to stderr would leave the ledger claiming a dispatch that never landed,
 * which is the exact lie this change exists to remove.
 *
 * A delivery that was SENT but unwitnessed does not fail the verb: the truth check has already found a session,
 * so the only unproven thing is the pickup's arrival. It is recorded as `dispatch-unwitnessed` and the verb
 * reports success — see {@link recordDispatchUnwitnessed} for the three things that recording deliberately does
 * not do.
 *
 * @param askIdentity the ask being dispatched
 * @param card the live progress card the worker is told to drive, so it never has to find one
 * @param dispatchId the already-minted dispatch id, for the lines this prints on success
 * @param home the resolved state home
 * @param launched the opened, already-recorded session and how its pickup's delivery ended
 * @param stores the turn stores the outcome is recorded in
 * @returns the process exit code
 */
async function confirmDispatchLanded({
  askIdentity,
  card,
  dispatchId,
  home,
  launched,
  stores,
}: {
  askIdentity: AskIdentity;
  card: StartedChecklist;
  dispatchId: string;
  home: string;
  launched: FreshSessionLaunched;
  stores: TurnStores;
}): Promise<number> {
  const { delivery, session } = launched;
  const phantom = await phantomReasonFor({ checkTruth: realVisibleSessionTruthCheck(), session });
  if (phantom !== undefined) {
    const recorded = await recordDispatchNeverLanded({ askIdentity, home, reason: phantom, stores });
    const unrecorded = recorded.isErr() ? [`and it was not recorded: ${recorded.error.message}`] : [];
    return refuse({ code: EXIT_ERROR, errors: [`the dispatch did not land: ${phantom}`, ...unrecorded] });
  }
  // The truth check above already ran and found a session, so an unwitnessed delivery here is exactly the
  // ambiguous case: something IS in that session, and only the pickup's arrival is unproven.
  if (delivery.kind === "unwitnessed") {
    // Whose delivery record the sweep reconciles an unwitnessed pickup against, possessive.
    const deliveryRecordOwner = session.harness === "app" ? "the desktop app's" : "cmux's";
    const recorded = await recordDispatchUnwitnessed({ askIdentity, home, session, stores });
    if (recorded.isErr()) {
      return refuse({ code: EXIT_ERROR, errors: [`dispatch-unwitnessed was not recorded: ${recorded.error.message}`] });
    }
    logger.error({
      msg:
        `turn dispatch: nothing witnessed the pickup command arriving in ${session.handle}, its ` +
        `composer was submitted again, and it was NOT re-typed — recorded dispatch-unwitnessed. The sweep ` +
        `tracks this ask like a running worker and reconciles it against ${deliveryRecordOwner} own ` +
        `delivery record; do not resend the line by hand.`,
    });
  }
  logger.out({ line: `dispatched to a fresh visible session — dispatch id ${dispatchId}` });
  logger.out({
    line: `its live progress card is ${askIdentity.channel}/${card.workingTs} — the worker drives it with turn status`,
  });
  logger.out({ line: `poll it with: slopweaver turn dispatch --poll ${dispatchId} --home ${home}` });
  return EXIT_OK;
}

/**
 * The fresh session's plan. The composition root for the roster port: one read, before anything is launched,
 * so a store outage refuses the dispatch rather than naming the asker off a roster the store no longer holds.
 */
async function freshSessionPlan({
  askIdentity,
  decision,
  dispatchId,
  home,
  question,
  routingInput,
  userId,
}: {
  askIdentity: AskIdentity;
  decision: RespondDecision;
  dispatchId: string;
  home: string;
  question: string;
  routingInput: RoutingJudgementInput;
  userId: string;
}): Promise<Result<VisibleSessionPlan, IdentityRosterError>> {
  const identityRoster = await identityRosterPort().read({ home });
  return identityRoster.map((snapshot) =>
    askSessionPlan({
      askIdentity,
      askQuestion: question,
      decision,
      dispatchId,
      home,
      identityRoster: snapshot,
      routingInput,
      spawnedAt: new Date().toISOString(),
      userId,
    }),
  );
}

/**
 * Handle the `fresh-visible-session` tier: open a real, watched session on `harness` and return immediately.
 *
 * @param askIdentity the ask being dispatched
 * @param briefPath the brief file path the launched session will be pointed back at
 * @param card the live progress card this ask already has standing, proved before this function is reachable
 * @param decision the parsed `respond` decision this tier is honouring
 * @param harness where the worker opens — a cmux workspace or a desktop-app session — recorded on the dispatch
 * @param home the resolved state home
 * @param leaseExpiresAt the freshly minted lease this dispatch is recorded under
 * @param question the ask's own question text, for the session's pickup instructions
 * @param routingInput the brief's routing input, carried into the durable dispatch record
 * @param stores the turn stores the dispatch is recorded in
 * @param userId the asking user's id, for the session's pickup instructions
 * @returns the process exit code
 */
export async function handleFreshVisibleSession({
  askIdentity,
  briefPath,
  card,
  decision,
  harness,
  home,
  leaseExpiresAt,
  question,
  routingInput,
  stores,
  userId,
}: {
  askIdentity: AskIdentity;
  briefPath: string;
  card: StartedChecklist;
  decision: RespondDecision;
  harness: HarnessName;
  home: string;
  leaseExpiresAt: string;
  question: string;
  routingInput: RoutingJudgementInput;
  stores: TurnStores;
  userId: string;
}): Promise<number> {
  const askPermalink = await resolveAskPermalinkOrRefuse({ askIdentity, home });
  if (askPermalink.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: turnCommandErrorLines({ error: askPermalink.error }) });
  }
  const dispatchId = dispatchIdOf({ askIdentity });
  const planned = await freshSessionPlan({ askIdentity, decision, dispatchId, home, question, routingInput, userId });
  if (planned.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [planned.error.message] });
  }
  const outcome = await launchAndInterpret({
    askIdentity,
    // Write the durable record BEFORE the pickup is sent — a fast fresh agent may otherwise act on a verified
    // pickup prompt before its own dispatch record exists (P3's boot-vs-delivery race). The launcher runs this at
    // the address it prepared the session at, and delivers nothing if it fails.
    beforeDelivery: async ({ session }) =>
      (
        await recordFreshDispatch({
          askIdentity,
          askPermalink: askPermalink.value,
          briefPath,
          decision,
          dispatchId,
          home,
          leaseExpiresAt,
          routingInput,
          session,
          stores,
        })
      ).mapErr((error) => error.message),
    briefPath,
    harness,
    home,
    leaseExpiresAt,
    plan: planned.value,
    stores,
  });
  if (outcome.kind === "refused") {
    return outcome.code;
  }
  return confirmDispatchLanded({ askIdentity, card, dispatchId, home, launched: outcome.launched, stores });
}
