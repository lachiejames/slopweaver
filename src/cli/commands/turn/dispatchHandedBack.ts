/**
 * The two tiers `turn dispatch` HANDS BACK to the calling session rather than launching anything: `inline`, and the
 * first call of `read-only-subagent`. Each records its `dispatched` event, starts the card's clock, and prints the
 * next command — split from `./dispatchInitial.ts`, which decides the tier and launches the third.
 */
import { logger } from "../../../lib/logger.js";
import { bundledLauncherPath } from "../../../lib/pluginRoot.js";
import type { StartedChecklist } from "../../../live/ask/checklist.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import { appendAskLifecycleEvent } from "../../../live/ask/store.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import type { ReadOnlyTask } from "../../../live/turn/subagent.js";
import type { RespondDecision } from "../../../live/turn/tier.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { refuse } from "./core.js";
import { tickerStartCommand } from "./tickerOwner.js";

/** Instructions for a bounded read-only subagent, synthesised from the question and the decision's needs. */
function subagentInstructionsFor({ question, decision }: { question: string; decision: RespondDecision }): string {
  const needs = decision.needs.map((need) => `${need.capabilityId} (${need.requirement}): ${need.reason}`).join("; ");
  return `Investigate: ${question}\n\nFocus on: ${needs.length === 0 ? "no specific live need was named" : needs}`;
}

/**
 * The FIRST step of an inline or read-only-subagent handoff: start this card's ticker, the same command a
 * fresh worker's step 0a prints. Pure.
 *
 * Measured (`src/__tests__/fixtures/replay/inline-turn-silent-card-19sep`): an inline turn
 * answered fifty minutes after it was dispatched, two review rounds in, and its card never moved once —
 * nothing on this path wrote it. The sweep's card push reads a fresh session's dispatch record, which an
 * inline turn never has, and no line here had ever asked for `turn watch`, which resolves an inline turn's
 * card from the calling session alone.
 *
 * @param briefPath the ask's brief
 * @param home the resolved state home
 * @param launcher the resolved absolute `bin/slopweaver`
 * @param tier which of the two handoffs is printing it
 * @returns the two lines, printed before the tier's own instruction
 */
export function cardClockLines({
  briefPath,
  home,
  launcher,
  tier,
}: {
  briefPath: string;
  home: string;
  launcher: string;
  tier: "inline" | "read-only-subagent";
}): readonly string[] {
  return [
    `${tier} — FIRST, start this card's clock ONCE, backgrounded with a bare & (it keeps the card saying how long the reader has waited, and stops itself once the ask is answered):`,
    `  ${tickerStartCommand({ briefPath, home, launcher })}`,
  ];
}

/** Every line of {@link cardClockLines}, written to stdout, with this build's own launcher. */
function printCardClock({
  briefPath,
  home,
  tier,
}: {
  briefPath: string;
  home: string;
  tier: "inline" | "read-only-subagent";
}): void {
  const launcher = bundledLauncherPath({ importMetaUrl: import.meta.url });
  for (const line of cardClockLines({ briefPath, home, launcher, tier })) {
    logger.out({ line });
  }
}

/**
 * Record a handed-back tier's `dispatched` event, refusing when the ask ledger will not take it — a tier handed
 * back with no dispatch recorded would leave the sweep reading the ask as never routed.
 *
 * @param askIdentity the ask being dispatched
 * @param decision the validated `respond` decision
 * @param home the resolved state home
 * @param leaseExpiresAt the lease this dispatch is recorded under
 * @param stores the turn stores
 * @param tier which handed-back tier
 * @returns the refusal's exit code, or `undefined` once recorded
 */
async function recordHandedBackDispatch({
  askIdentity,
  decision,
  home,
  leaseExpiresAt,
  stores,
  tier,
}: {
  askIdentity: AskIdentity;
  decision: RespondDecision;
  home: string;
  leaseExpiresAt: string;
  stores: TurnStores;
  tier: "inline" | "read-only-subagent";
}): Promise<number | undefined> {
  const appended = await appendAskLifecycleEvent({
    asks: stores.askLedgers.asks,
    event: { ...askIdentity, decision, kind: "dispatched", leaseExpiresAt, tier, tsIso: new Date().toISOString() },
    home,
  });
  return appended.isErr() ? refuse({ code: EXIT_ERROR, errors: [appended.error.message] }) : undefined;
}

/**
 * Handle the `inline` tier: record it, hand the next command straight back.
 *
 * @param card the live progress card this ask already has standing, named in the handoff
 * @param decisionPath the decision file the printed `turn answer` command points at
 * @param leaseExpiresAt the lease this dispatch is recorded under
 * @returns the process exit code
 */
export async function handleInline({
  askIdentity,
  briefPath,
  card,
  decision,
  decisionPath,
  home,
  leaseExpiresAt,
  stores,
}: {
  askIdentity: AskIdentity;
  briefPath: string;
  card: StartedChecklist;
  decision: RespondDecision;
  decisionPath: string;
  home: string;
  leaseExpiresAt: string;
  stores: TurnStores;
}): Promise<number> {
  const refused = await recordHandedBackDispatch({
    askIdentity,
    decision,
    home,
    leaseExpiresAt,
    stores,
    tier: "inline",
  });
  if (refused !== undefined) {
    return refused;
  }
  logger.out({ line: `the live progress card for this ask is ${askIdentity.channel}/${card.workingTs}` });
  printCardClock({ briefPath, home, tier: "inline" });
  logger.out({ line: "inline — compose the answer now, from context and judgement alone, then run:" });
  logger.out({
    line: `  slopweaver turn answer --brief ${briefPath} --decision ${decisionPath} --answer <answer-file.json>`,
  });
  return EXIT_OK;
}

/**
 * Handle the FIRST `read-only-subagent` call: record it, hand back the task to run natively.
 *
 * @param card the live progress card this ask already has standing, named in the handoff
 * @param decisionPath the decision file the printed `--subagent-report` command points at
 * @param leaseExpiresAt the lease this dispatch is recorded under
 * @param question the ask's question, which the subagent's instructions are synthesised from
 * @returns the process exit code
 */
export async function handleReadOnlySubagentFirstCall({
  askIdentity,
  briefPath,
  card,
  decision,
  decisionPath,
  home,
  leaseExpiresAt,
  question,
  stores,
}: {
  askIdentity: AskIdentity;
  briefPath: string;
  card: StartedChecklist;
  decision: RespondDecision;
  decisionPath: string;
  home: string;
  leaseExpiresAt: string;
  question: string;
  stores: TurnStores;
}): Promise<number> {
  const refused = await recordHandedBackDispatch({
    askIdentity,
    decision,
    home,
    leaseExpiresAt,
    stores,
    tier: "read-only-subagent",
  });
  if (refused !== undefined) {
    return refused;
  }
  const task: ReadOnlyTask = { ask: askIdentity, instructions: subagentInstructionsFor({ decision, question }) };
  logger.out({ line: `the live progress card for this ask is ${askIdentity.channel}/${card.workingTs}` });
  printCardClock({ briefPath, home, tier: "read-only-subagent" });
  logger.out({ line: "read-only-subagent — run this via YOUR OWN native read-only subagent mechanism:" });
  logger.out({ line: JSON.stringify(task, null, 2) });
  logger.out({ line: "then write its evidence (an ExecutionEvidence JSON) to a file and run:" });
  logger.out({
    line: `  slopweaver turn dispatch --brief ${briefPath} --decision ${decisionPath} --subagent-report <evidence-file.json>`,
  });
  return EXIT_OK;
}
