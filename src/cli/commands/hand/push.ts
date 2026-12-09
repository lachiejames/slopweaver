/**
 * `slopweaver hand push` — the push lane: one macOS notification, and only when something ARRIVED.
 *
 * The owner's design: a lane that reaches them off the fleet briefing, saying a live thing is blocked and needs
 * a sign-in, or that pull requests are ready and need code owners picked. Both of those reach this verb as local
 * reads: the sign-in case off the ask-lifecycle log that `turn block` writes, and the code-owner case as a
 * hand step the session that got the pull request ready posted (`../../../hand/push/select.ts` carries why
 * that is better than a second GitHub ranking inside a notification lane).
 *
 * Safe to run on a schedule, and that is the whole design: the decision reads no clock, so a set that has
 * not changed can be looked at every fifteen minutes forever and the owner is never pinged twice about it.
 */
import { err, ok, type Result } from "#lib/result.js";
import { macosOnly, raiseHandNote } from "../../../hand/note/raise.js";
import { buildPushNotice } from "../../../hand/push/notice.js";
import {
  decidePush,
  handStepSubject,
  type PushSubject,
  type WaitingAskPremise,
  waitingAskSubject,
} from "../../../hand/push/select.js";
import { sendPushNotice } from "../../../hand/push/send.js";
import { reconcileHandSteps } from "../../../hand/reconcile.js";
import type { HandStep } from "../../../hand/step.js";
import { readOpenHandSteps } from "../../../hand/store.js";
import type { AskLedgerError } from "../../../live/ask/errors.js";
import { foldAskLifecycle, parseAskLifecycleLog } from "../../../live/ask/lifecycle.js";
import { type AskLifecyclePort, type SlackAskLedgers, slackAskLedgers } from "../../../live/ask/ports.js";
import { blockedAsks } from "../../../live/turn/blockedOnHuman.js";
import { noteKeptDown } from "../../../monitor/kindAnswerGate.js";
import { kindAnswerOffer } from "../../../monitor/noteAnswers.js";
import type { KindAnswerPorts } from "../../../monitor/statePorts.js";
import { rankWaiting } from "../../../waiting/rank.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { refuseRunnerOnStandingRuling } from "../../rulingGateDoor.js";

import { PUSH_USAGE, parseHandPushArgs, VERB_ARG_OFFSET } from "./core.js";
import {
  bySession,
  type HandDeps,
  productionHandDeps,
  reportReconciled,
  reportUnparsed,
  resolvedHomeOf,
} from "./deps.js";
import { pushPassInputs } from "./pushAwake.js";

/**
 * Every ask standing `waiting` on the owner, as this lane's own premise.
 *
 * A `ready-to-resume` row is deliberately NOT a subject: the owner has already done that one, and what is owed is a
 * re-dispatch by a session rather than anything of the owner's.
 *
 * A home that never captured an ask yields NO subjects. A ledger the store cannot give is a refusal: the verb ends
 * with the ledger's message rather than push as though nothing waited.
 *
 * @param asks the ask lifecycle port
 * @param home the state home
 * @returns the waiting asks, as premises, or the ledger's refusal
 */
export async function waitingAskPremises({
  asks,
  home,
}: {
  asks: AskLifecyclePort;
  home: string;
}): Promise<Result<readonly WaitingAskPremise[], AskLedgerError>> {
  const text = await asks.readAll({ home });
  if (text.isErr()) {
    return err(text.error);
  }
  const parsed = parseAskLifecycleLog({ text: text.value });
  return ok(
    blockedAsks({ folded: foldAskLifecycle({ events: parsed.events }) })
      .filter((ask) => ask.standing === "waiting" && ask.blocked.need !== "other")
      .map((ask) => ({
        headline: ask.blocked.what,
        id: `${ask.channel}/${ask.messageTs}`,
        kind: ask.blocked.need === "sign-in" ? ("sign-in" as const) : ("go-ahead" as const),
      })),
  );
}

/**
 * Everything outstanding on the owner right now, RANKED: what blocks a colleague first, then the fleet's own stopped
 * work, then check-ins — the one ranking every surface shares. Within a tier, hand steps before asks and each
 * register's oldest first, as before.
 *
 * @param steps the open hand steps, oldest first
 * @param asks the asks standing waiting on the owner
 * @returns the subjects, in the order the lane shows them
 */
export function outstandingSubjects({
  steps,
  asks,
}: {
  steps: readonly HandStep[];
  asks: readonly WaitingAskPremise[];
}): readonly PushSubject[] {
  return rankWaiting({
    items: [...steps.map((step) => handStepSubject({ step })), ...asks.map((ask) => waitingAskSubject({ ask }))],
    tierOf: (subject) => subject.tier,
  });
}

/**
 * Run `hand push` against injected seams.
 *
 * @param askLedgers the Slack ask ledgers the waiting asks are read from
 * @param rest the argv tail after `hand push`
 * @param deps everything the verb touches outside itself
 * @returns the process exit code
 */
export async function runHandPush({
  askLedgers,
  rest,
  deps,
}: {
  askLedgers: SlackAskLedgers;
  rest: readonly string[];
  deps: HandDeps;
}): Promise<number> {
  const gated = refuseRunnerOnStandingRuling({ noun: "hand", rest, verb: "push" });
  if (gated !== undefined) {
    return gated;
  }
  return pushPass({ askLedgers, deps, rest });
}

/** Answer `--help`, or parse the argv: an exit code when the verb ends here, else the parsed flags. */
function pushFlags({
  deps,
  rest,
}: {
  deps: HandDeps;
  rest: readonly string[];
}): number | Parameters<typeof resolvedHomeOf>[0]["values"] {
  if (rest.includes("--help") || rest.includes("-h")) {
    deps.writeOut(PUSH_USAGE);
    return EXIT_OK;
  }
  const parsed = parseHandPushArgs({ rest });
  if (parsed.isErr()) {
    parsed.error.forEach((problem) => {
      deps.writeDiagnostic(problem);
    });
    deps.writeDiagnostic(PUSH_USAGE);
    return EXIT_USAGE;
  }
  return parsed.value.values;
}

/** One `hand push` pass, past the ruling gate {@link runHandPush} asks first. */
async function pushPass({
  askLedgers,
  rest,
  deps,
}: {
  askLedgers: SlackAskLedgers;
  rest: readonly string[];
  deps: HandDeps;
}): Promise<number> {
  const values = pushFlags({ deps, rest });
  if (typeof values === "number") {
    return values;
  }
  const resolvedHome = resolvedHomeOf({ values });
  const nowIso = deps.now();
  const reconciled = await reconcileHandSteps({
    bySession: bySession({ values }),
    home: resolvedHome,
    nowIso,
    register: deps.register,
    state: deps,
  });
  if (reconciled.isErr()) {
    deps.writeDiagnostic(`hand push: ${reconciled.error.message}`);
    return EXIT_ERROR;
  }
  reportReconciled({ deps, outcome: reconciled.value, verb: "hand push" });
  const read = await readOpenHandSteps({ home: resolvedHome, register: deps.register });
  if (read.isErr()) {
    deps.writeDiagnostic(`hand push: ${read.error.message}`);
    return EXIT_ERROR;
  }
  reportUnparsed({ deps, unparsed: read.value.unparsed, verb: "hand push" });
  // Either store down is the pass's refusal before anything is sent (`./pushAwake.ts`).
  const inputs = await pushPassInputs({ deps, home: resolvedHome, nowIso, steps: read.value.steps });
  if (inputs.isErr()) {
    deps.writeDiagnostic(`hand push: ${inputs.error.message}`);
    return EXIT_ERROR;
  }
  const { before, pressFaulted, steps } = inputs.value;
  const faulted = ({ code }: { code: number }): number => (pressFaulted ? EXIT_ERROR : code);
  const waiting = await waitingAskPremises({ asks: askLedgers.asks, home: resolvedHome });
  if (waiting.isErr()) {
    deps.writeDiagnostic(`hand push: ${waiting.error.message}`);
    return EXIT_ERROR;
  }
  const outstanding = outstandingSubjects({ asks: waiting.value, steps });
  const decision = decidePush({ before, outstanding });
  if (values["dry-run"] === true) {
    return faulted({
      code: report({ decision, delivery: { line: "not sent (--dry-run)", posted: false }, deps, values }),
    });
  }
  const delivery = decision.send
    ? await deliver({ decision, deps, home: resolvedHome, steps })
    : { line: "nothing new", posted: false };
  // An arrival the owner was never actually shown must NOT enter the ledger: `before` is "what the owner has been told
  // about", so recording a failed banner would retire that subject silently and the owner would never hear about it
  // again. A pass that only cleared members still records — nothing was owed to the owner there.
  if (decision.record && (delivery.posted || !decision.send)) {
    const row = { atIso: nowIso, outstanding: outstanding.map((subject) => subject.id), sent: delivery.posted };
    const recorded = await deps.pushLedger.record({ home: resolvedHome, row });
    if (recorded.isErr()) {
      deps.writeDiagnostic(`hand push: ${recorded.error.message}`);
      return EXIT_ERROR;
    }
  }
  return faulted({ code: report({ decision, delivery, deps, values }) });
}

/**
 * What one pass actually delivered, as opposed to what it decided to deliver.
 *
 * `posted` is the BANNER's own outcome and nothing else's, because it is the only thing the ledger may be
 * advanced on: a note that failed to draw after a banner the owner saw still leaves them told. The distinction is not
 * cosmetic — an earlier shape recorded `sent: decision.send`, so a pass that decided to send and then failed
 * wrote the arrival into the ledger anyway and the subject was never pushed again.
 */
interface PushDelivery {
  /** Whether the notification really reached macOS. */
  readonly posted: boolean;
  /** One phrase saying what happened, for `--json` and for the verb's own output. */
  readonly line: string;
}

/**
 * The arrival whose note this push raises: the first one the owner's kind answers leave free, else the first one — whose
 * raise then reports it kept down. A kind the owner muted, or a subject the owner held, never takes the note's one slot from an
 * arrival of another kind. An arrival whose answers could not be read is never "free": its raise then names the register
 * that would not answer.
 *
 * @param arrivals the open steps that arrived, in arrival order
 * @param kindAnswers the owner's mutes and holds until worse
 * @returns the step to raise, or `undefined` when nothing arrived
 */
async function noteStepOf({
  arrivals,
  home,
  kindAnswers,
}: {
  arrivals: readonly HandStep[];
  home: string;
  kindAnswers: KindAnswerPorts;
}): Promise<HandStep | undefined> {
  for (const open of arrivals) {
    const keptDown = await noteKeptDown({ home, kindAnswers, step: open });
    if (keptDown.isOk() && keptDown.value === undefined) {
      return open;
    }
  }
  return arrivals[0];
}

/**
 * Raise the note for the top hand step among what arrived, then post the banner saying where it is.
 *
 * The note goes up for the highest-ranked hand step among the arrivals, by the order `arrived` already
 * carries: the banner has room for one line and the note has the literal, the address and the buttons, which
 * is the progressive disclosure rule 7 asks for on a surface that cannot hold both. Another step's note already
 * up never holds it back: notes stack, cascaded, and the arrival's draws in front.
 *
 * The note is raised BEFORE the banner so the banner can say where the step is. That order does not touch
 * the ledger rule: `posted` is still the banner's own outcome, and a note that drew before a failed banner
 * is kept by the next pass rather than drawn twice.
 *
 * @param decision what the lane decided
 * @param steps the open hand steps
 * @param home the state home
 * @param deps the verb's seams
 * @returns whether the banner posted, and one phrase saying what was delivered
 */
async function deliver({
  decision,
  steps,
  home,
  deps,
}: {
  decision: ReturnType<typeof decidePush>;
  steps: readonly HandStep[];
  home: string;
  deps: HandDeps;
}): Promise<PushDelivery> {
  const platform = macosOnly({ platform: deps.platform });
  if (platform !== undefined) {
    return { line: platform.message, posted: false };
  }
  const arrivals = decision.arrived
    .map((subject) => steps.find((open) => subject.id === `hand:${open.id}`))
    .filter((open) => open !== undefined);
  const step = await noteStepOf({ arrivals, home, kindAnswers: deps });
  const note = step === undefined ? undefined : await raiseForArrival({ deps, home, step });
  const noteShown = note?.shown === true && decision.arrived[0]?.id === `hand:${note.id}`;
  const notice = buildPushNotice({
    arrived: decision.arrived,
    noteShown,
    outstandingCount: decision.outstanding.length,
  });
  if (notice.isErr()) {
    return { line: notice.error.message, posted: false };
  }
  const posted = sendPushNotice({ notice: notice.value, run: deps.run });
  if (posted.isErr()) {
    return { line: posted.error.message, posted: false };
  }
  if (note === undefined) {
    return { line: `notified: ${notice.value.title} — ${notice.value.subtitle}`, posted: true };
  }
  return { line: `notified, and ${note.line}`, posted: true };
}

/**
 * Raise one arrival's note, keeping it if it is already up, and report what it did.
 *
 * @param step the arriving hand step
 * @param home the state home
 * @param deps the verb's seams
 * @returns the step's id, whether its note is on screen now, and one phrase
 */
async function raiseForArrival({ step, home, deps }: { step: HandStep; home: string; deps: HandDeps }): Promise<{
  id: string;
  shown: boolean;
  line: string;
}> {
  // The owner's mute of the kind, or their hold until it reads worse, keeps the NOTE down; the banner still names the card.
  const keptDown = await noteKeptDown({ home, kindAnswers: deps, step });
  // A register that will not answer draws nothing over an answer it could not read, and says so.
  if (keptDown.isErr()) {
    return { id: step.id, line: `the note did not come up: ${keptDown.error.message}`, shown: false };
  }
  if (keptDown.value !== undefined) {
    return { id: step.id, line: `${step.id}'s note is ${keptDown.value}`, shown: false };
  }
  const raised = await raiseHandNote({
    holds: deps,
    home,
    kindAnswers: kindAnswerOffer({ step }),
    level: "ordinary",
    nowIso: deps.now(),
    run: deps.run,
    step,
    whenLive: "keep",
  });
  if (raised.isErr()) {
    return { id: step.id, line: `the note did not come up: ${raised.error.message}`, shown: false };
  }
  if (raised.value.kind === "kept") {
    return { id: step.id, line: `${step.id} was already floating top right`, shown: true };
  }
  return { id: step.id, line: `${step.id} is floating top right, in front of any note already up`, shown: true };
}

/**
 * Print what the pass decided, and exit non-zero when a banner was owed and did not go out.
 *
 * A send that was decided and did not happen is rule 6's failure mode exactly — the owner is blocked and does not
 * know — so it is an error rather than a line in a log nobody reads. A platform that has no notifications at
 * all is not that: `NOT_THIS_PLATFORM` is a fact about the machine, it is reported, and the exit stays 0.
 *
 * @param decision what the lane decided
 * @param delivery whether the banner posted, and what to print
 * @param values the parsed flags
 * @param deps the verb's seams
 * @returns the process exit code
 */
function report({
  decision,
  delivery,
  values,
  deps,
}: {
  decision: ReturnType<typeof decidePush>;
  delivery: PushDelivery;
  values: Readonly<Record<string, unknown>>;
  deps: HandDeps;
}): number {
  const dryRun = values["dry-run"] === true;
  const undelivered = decision.send && !delivery.posted && !dryRun && deps.platform === "darwin";
  if (values["json"] === true) {
    deps.writeOut(
      JSON.stringify({
        arrived: decision.arrived,
        outstanding: decision.outstanding,
        posted: delivery.posted,
        recorded: decision.record && (delivery.posted || !decision.send),
        send: decision.send,
        sent: delivery.line,
        why: decision.why,
      }),
    );
    return undelivered ? EXIT_ERROR : EXIT_OK;
  }
  deps.writeOut(`hand push: ${decision.why}`);
  deps.writeOut(`  ${delivery.line}`);
  if (undelivered) {
    deps.writeDiagnostic("hand push: the banner did not go out, so nothing was recorded — the next pass retries it");
    return EXIT_ERROR;
  }
  return EXIT_OK;
}

/** `slopweaver hand push`. */
export const handPushCommand = defineCommand({
  run: (argv) =>
    runHandPush({ askLedgers: slackAskLedgers(), deps: productionHandDeps(), rest: argv.slice(VERB_ARG_OFFSET) }),
});
