/**
 * `slopweaver turn block` — the turn has got as far as it can, and one step needs the owner.
 *
 * The worked case: someone asks the bot to deploy a Datadog monitor, the deploy needs a local Google Cloud
 * sign-in, and only the owner can do that sign-in — a chore they do about once a day. Two triggers are the
 * whole trigger set: signing in, and approving something risky. The second is a standing principle on its
 * own: if it is risky, tag the owner first and do not proceed until the owner gives the go ahead.
 *
 * ## What one call does, and the order it does it in
 *
 * 1. **The durable event first**, so the ask is recorded NOT DONE even if everything after this dies. That
 *    ordering is the point of the whole feature: an ask that stopped short and is not on the log as stopped
 *    short is one a later sweep reads as a live dispatch, expires the lease of, and re-admits as stranded —
 *    which is the turn being silently re-run rather than resumed.
 * 2. **The card**, edited in place so the last step wears the hourglass and nothing on it says failed.
 * 3. **The in-thread tag**, so the asker and anyone watching can see what the hold-up actually is.
 * 4. **A second `blocked-on-human` event carrying the tag's own `ts`**, appended only once the tag is
 *    standing. Two events for one block, deliberately, and the same intended-then-confirmed shape
 *    `../../../live/ask/lifecycle.ts` already uses for `triage-cleanup-intended`/`triaged-no-response`: the
 *    fold takes the last, so the confirmed one wins, and a crash between them leaves the ask correctly
 *    blocked with no tag recorded rather than correctly tagged with no block recorded.
 * 5. **On a browser sign-in (`--sign-in-url`), the `turn-signed-out` monitor fires at once** — a floating note and a
 *    top-of-queue card saying to log into that origin, opened in the owner's work Chrome. The aim is that
 *    anything useful is reachable before the bot answers, so the card says to log into the origin right now. Through the monitor lane rather than
 *    `hand post`, because only the chair posts a note by hand and this verb runs in a bot seat.
 *
 * ## What it does NOT do
 *
 * It never settles a lifecycle reaction. The tagged message keeps the capture `:eyes:`, because the turn is
 * genuinely still being worked — the eyes are replaced with a tick when
 * the answer finally posts, and swapping it to a warning halfway would be the failure look the card is
 * carefully avoiding, printed on the message everyone scrolls past.
 *
 * It never REFUSES for want of a Slack token, either, and that is the same reasoning one layer down: the
 * durable half of this state is the fact that the ask is not done, and declining to record that because
 * Slack is unreachable would turn a bad connection into a turn that silently reads as finished. With no
 * token the event is written and both Slack halves are REPORTED as not attempted — which is also what makes
 * this verb's whole ordering provable offline.
 *
 * It never keeps the session alive waiting. Entering this state ends the dispatch, so the worker finishes
 * and gives back its lease, its burst slot and the single bot listener token this machine runs one of — a
 * turn sitting blocked for a week while holding that token would put every other ask behind a sign-in the owner has
 * not done yet.
 */

import { slackBotToken } from "../../../config.js";
import { logger } from "../../../lib/logger.js";
import type { Result } from "../../../lib/result.js";
import type { BlockedOnHumanEvent } from "../../../live/ask/lifecycle.js";
import { appendAskLifecycleEvent } from "../../../live/ask/store.js";
import { blockedStepText } from "../../../live/turn/blockedOnHuman.js";
import { type TurnStores, turnStores } from "../../../live/turn/ports.js";
import { type ProgressStageEvent, readProgressLog } from "../../../live/turn/progressLog.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { type ParsedFlags, parseFlags } from "../../parseFlags.js";
import { productionMonitorDeps } from "../monitor/deps.js";
import { type ReadyBlock, showBlockedCard, tagOwner, turnBlockPlan } from "./blockCard.js";
import { type BlockInputs, turnBlockInputs } from "./blockInputs.js";
import { TURN_BLOCK_USAGE } from "./blockUsage.js";
import { cardAuthorLabel, cardEditContext, cardEditSupervisor, refuseWith } from "./cardGates.js";
import { str, TURN_BLOCK_FLAG_SPEC } from "./core.js";
import { turnCommandErrorLines } from "./errors.js";
import { fireTurnSignedOut } from "./signInCard.js";

/** Where this verb's own arguments start in `process.argv`: `[node, cli, turn, block, …]`, so FOUR. */
const VERB_ARG_OFFSET = 4;

/**
 * Parse the verb's argv tail. Pure — no filesystem, no network, so a bad flag is refused before any effect.
 *
 * @param rest the argv tail after `turn block`
 * @returns the parsed flags, or the rejections
 */
export function parseTurnBlockArgs({ rest }: { rest: readonly string[] }): Result<ParsedFlags> {
  return parseFlags({
    args: rest,
    spec: { boolean: [...TURN_BLOCK_FLAG_SPEC.boolean], string: [...TURN_BLOCK_FLAG_SPEC.string] },
  });
}

/**
 * Every gate this verb must pass before it may touch Slack, folded into one flat step — the same five
 * `./status.ts` passes, from the same `./cardGates.ts`. A store that cannot read the progress log or the dispatch
 * record refuses here, before anything is recorded.
 *
 * @param inputs the need and the sentence, already validated
 * @param stores the turn records and the ask ledgers
 * @param values the parsed flag values
 * @returns everything needed to actually block, or the exact exit code a refusal already reported
 */
async function readyBlock({
  inputs,
  stores,
  values,
}: {
  inputs: BlockInputs;
  stores: TurnStores;
  values: Readonly<Record<string, string | boolean>>;
}): Promise<ReadyBlock | { readonly code: number }> {
  const gated = await cardEditContext({ stores, usage: TURN_BLOCK_USAGE, values, verb: "turn block" });
  if ("code" in gated) {
    return gated;
  }
  const { brief, home, started } = gated;
  const resolved = cardEditSupervisor({ values, verb: "turn block" });
  if (resolved.isErr()) {
    return { code: refuseWith({ code: EXIT_USAGE, errors: turnCommandErrorLines({ error: resolved.error }) }) };
  }
  const supervisor = resolved.value;
  const askIdentity = gated.askIdentity;
  const token = slackBotToken({ home });
  const stage: ProgressStageEvent = {
    kind: "stage",
    text: blockedStepText({ what: inputs.what }),
    tsIso: new Date().toISOString(),
    worker: supervisor.id,
  };
  const log = await readProgressLog({ askIdentity, home, turnRecords: stores.turnRecords });
  if (log.isErr()) {
    return { code: refuseWith({ code: EXIT_ERROR, errors: [log.error.message] }) };
  }
  const modelId = await cardAuthorLabel({
    askIdentity,
    home,
    modelOverride: str({ key: "model", values }),
    stores,
    supervisor,
  });
  if (modelId.isErr()) {
    return { code: refuseWith({ code: EXIT_ERROR, errors: [modelId.error.message] }) };
  }
  const timeline = [...log.value.timeline, stage];
  return {
    askIdentity,
    home,
    inputs,
    modelId: modelId.value,
    plan: turnBlockPlan({ askIdentity, need: inputs.need, question: brief.question, started, timeline }),
    question: brief.question,
    stage,
    stageCount: timeline.filter((event) => event.kind === "stage").length,
    started,
    stores,
    supervisor,
    token,
  };
}

/**
 * Run the block verb.
 *
 * @param argv the FULL process argv — the router passes it whole, and the tail starts at {@link VERB_ARG_OFFSET}
 * @returns the process exit code
 */
export async function runTurnBlock(argv: readonly string[]): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: TURN_BLOCK_USAGE });
    return EXIT_OK;
  }
  const parsed = parseTurnBlockArgs({ rest });
  if (parsed.isErr()) {
    return refuseWith({ code: EXIT_USAGE, errors: parsed.error, usage: TURN_BLOCK_USAGE });
  }
  const values = parsed.value.values;
  const read = turnBlockInputs({ values });
  if (read.kind === "invalid") {
    return refuseWith({ code: EXIT_USAGE, errors: read.problems, usage: TURN_BLOCK_USAGE });
  }
  // The composition root: built once, here, and handed down.
  return blockTurn({ inputs: read.inputs, stores: turnStores(), values });
}

/**
 * Block a turn on the owner from inputs already read — the one effect path `turn block` and `turn reach` share,
 * so a block entered because a reachability check found a page signed out is the same four steps in the same order.
 *
 * @param inputs the need, the sentence and, on a browser sign-in, its origin
 * @param stores the turn records and the ask ledgers, built once by the caller's composition root
 * @param values the caller's parsed flags — `--brief`, `--home`, `--model`, `--session-url`, `--dry-run`
 * @returns the process exit code
 */
export async function blockTurn({
  inputs,
  stores,
  values,
}: {
  inputs: BlockInputs;
  stores: TurnStores;
  values: Readonly<Record<string, string | boolean>>;
}): Promise<number> {
  const ready = await readyBlock({ inputs, stores, values });
  if ("code" in ready) {
    return ready.code;
  }
  if (values["dry-run"] === true) {
    logger.out({ line: JSON.stringify(ready.plan, null, 2) });
    logger.out({
      line: `dry run — nothing was sent, nothing was recorded. would block ${ready.askIdentity.channel}/${ready.askIdentity.messageTs} on the owner [need=${ready.inputs.need}]`,
    });
    return EXIT_OK;
  }
  return block({ ready });
}

/**
 * The summary line's tag clause: the in-thread tag's own ts, or that the tag was not posted.
 *
 * @param tagTs the posted tag's ts, `undefined` when it did not post
 * @returns the clause, `tag=` and what became of the tag
 */
function tagClause({ tagTs }: { tagTs: string | undefined }): string {
  if (tagTs === undefined) {
    return "tag=not posted";
  }
  return `tag=${tagTs}`;
}

/**
 * Record the block, show it, and tag the owner — in that order, for the reason this file's header states.
 *
 * @param ready everything the gates resolved
 * @returns the process exit code
 */
async function block({ ready }: { ready: ReadyBlock }): Promise<number> {
  const { askIdentity, home, inputs, started } = ready;
  const event: BlockedOnHumanEvent = {
    ...askIdentity,
    kind: "blocked-on-human",
    need: inputs.need,
    stepText: ready.stage.text,
    tsIso: ready.stage.tsIso,
    what: inputs.what,
    ...(inputs.signInOrigin === undefined ? {} : { signInOrigin: inputs.signInOrigin }),
  };
  const asks = ready.stores.askLedgers.asks;
  // The durable event first, and nothing after it without it: a block not on the ledger is one a sweep re-runs.
  const recorded = await appendAskLifecycleEvent({ asks, event, home });
  if (recorded.isErr()) {
    return refuseWith({ code: EXIT_ERROR, errors: [`turn block: nothing was shown — ${recorded.error.message}`] });
  }
  const advanced = await showBlockedCard({ ready });
  const tagTs = await tagOwner({ ready });
  if (tagTs !== undefined) {
    const confirmed = await appendAskLifecycleEvent({
      asks,
      event: { ...event, tagTs, tsIso: new Date().toISOString() },
      home,
    });
    if (confirmed.isErr()) {
      logger.error({ msg: `turn block: the tag posted but its ts was not recorded — ${confirmed.error.message}` });
    }
  }
  if (inputs.signInOrigin !== undefined) {
    // Last, and never able to undo what is above: the block is recorded and shown whether or not the card posts.
    await fireTurnSignedOut({
      bySession: ready.supervisor.id,
      deps: productionMonitorDeps(),
      home,
      verb: "turn block",
    });
  }
  logger.out({
    line:
      `turn block: ${askIdentity.channel}/${askIdentity.messageTs} is waiting on the owner — ` +
      `${inputs.what} [need=${inputs.need}, card=${advanced ? "hourglass shown" : "NOT advanced"}, ` +
      `${tagClause({ tagTs })}]`,
  });
  logger.out({
    line:
      `when the owner has done it: slopweaver turn unblock --channel ${askIdentity.channel} ` +
      `--message-ts ${askIdentity.messageTs} --note "<what the owner did>"`,
  });
  logger.out({ line: `the card this resumes is ${askIdentity.channel} ts ${started.workingTs} — it stays standing` });
  return EXIT_OK;
}

export const turnBlockCommand = defineCommand({ run: runTurnBlock });
