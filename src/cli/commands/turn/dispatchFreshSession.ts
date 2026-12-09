/**
 * `turn dispatch`'s `fresh-visible-session` tier: resolve a durable permalink, launch a real watched session on
 * the `--harness` named (a cmux workspace or a desktop-app session), write its record at the address the harness
 * prepared before its pickup is delivered, and prove the recorded session actually holds a host before this verb
 * reports success. The launch itself, and how a failed one is recorded, is `./dispatchLaunch.ts`.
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
import type { AskIdentity } from "../../../live/ask/identity.js";
import { slackAskPermalink } from "../../../live/slack/permalink.js";
import { askSessionPlan } from "../../../live/turn/askSessionPlan.js";
import { dispatchIdOf, sameSlackWorkspace } from "../../../live/turn/dispatch.js";
import type { FreshSessionLaunched } from "../../../live/turn/freshSession.js";
import type { RoutingJudgementInput } from "../../../live/turn/judgement.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import type { FreshVisibleSessionRef, RespondDecision } from "../../../live/turn/tier.js";
import type { SlackSelfIdentity } from "../../../outbound/slack/lifecycleGuards.js";
import type { HarnessName } from "../../../sessionHarness/harnessName.js";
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
import { launchAndInterpret } from "./dispatchLaunch.js";
import { type TurnCommandError, TurnCommandErrors, turnCommandErrorLines } from "./errors.js";
import { realVisibleSessionTruthCheck } from "./turnSessionHost.js";

/**
 * One side of a workspace mismatch as the refusal names it. `auth.test` may answer without a team id, and the
 * refusal still has to say which side that was.
 *
 * @param identity what `auth.test` reported for one token
 * @returns the team id, or `unknown` when Slack named none
 */
export function mismatchTeam({ identity }: { identity: SlackSelfIdentity }): string {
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
 * The durable record write the launcher runs BEFORE the pickup is sent — a fast fresh agent may otherwise act on a
 * verified pickup prompt before its own dispatch record exists (P3's boot-vs-delivery race). The launcher runs it
 * at the address it prepared the session at, and delivers nothing if it fails.
 *
 * @param record every field of the dispatch record but the session the launcher prepared
 * @returns the launcher's `beforeDelivery` hook
 */
function recordBeforeDelivery({
  record,
}: {
  record: Omit<Parameters<typeof recordFreshDispatch>[0], "session">;
}): (options: { readonly session: FreshVisibleSessionRef }) => Promise<Result<void, string>> {
  return async ({ session }) => (await recordFreshDispatch({ ...record, session })).mapErr((error) => error.message);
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
  const record = { askIdentity, askPermalink: askPermalink.value, briefPath, decision, dispatchId, home };
  const outcome = await launchAndInterpret({
    askIdentity,
    beforeDelivery: recordBeforeDelivery({ record: { ...record, leaseExpiresAt, routingInput, stores } }),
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
