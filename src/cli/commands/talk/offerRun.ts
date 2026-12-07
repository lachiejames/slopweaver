/**
 * `slopweaver talk offer` — what a Talk call is minted with. Every call rides the owner's ChatGPT plan, never platform.openai usage.
 *
 * It prints what the console launches `codex app-server` with and tells it — the thread, the realtime start, the
 * argv, the credentials to strip, and the `$CODEX_HOME` of the register row that pays — and reads no SDP: the
 * browser's offer goes to the app-server the console holds for the call (`site/lib/talkPlanLaunch.ts`).
 * `src/talk/planSession.ts` carries the measurement.
 *
 * Which row pays is the same decision a Codex seat takes (`src/codex/seatDecision.ts`: one plan
 * of either provider runs all of Slopweaver). That decision's bounded fleet read asks each Codex store for its
 * account and rate limits; it starts no model thread and no realtime session. No row may pay — paused, at the owner's
 * usage limit, monthly-spend, signed out, or none registered — and the verb refuses with that row's reason
 * (`src/talk/planRoute.ts`), never the ambient home. The composition on the routed row is `./offerComposition.ts`,
 * which `talk messenger` shares, so the Messenger's ChatGPT arm prints this verb's exact report.
 */
import type { CodexSeatRoute } from "../../../cmux/seatRoute.js";
import { logger } from "../../../lib/logger.js";
import { TEST_INSTANCE_LEFT_OUT } from "../../../talk/mintContext.js";
import { talkPlanRefusal } from "../../../talk/planRoute.js";
import { decideTalkSeat } from "../../../talk/talkSeat.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { type OfferArgs, parseOfferArgs, talkHomeOf } from "./args.js";
import { composePlanOffer, type PlanOfferReport, productionOfferReads } from "./offerComposition.js";
import { offerHomesOf } from "./offerInstanceArgs.js";
import { TALK_OFFER_USAGE } from "./usage.js";

/** How many argv entries precede the verb's own flags: `[node, bin, "talk", "offer", ...]`. */
const VERB_ARG_OFFSET = 4;

/**
 * Run the `talk offer` verb.
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export async function runTalkOffer(argv: readonly string[]): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: TALK_OFFER_USAGE });
    return EXIT_OK;
  }
  const parsed = parseOfferArgs({ rest });
  if (parsed.isErr()) {
    logger.error({ msg: parsed.error.message });
    logger.error({ msg: TALK_OFFER_USAGE });
    return EXIT_USAGE;
  }
  return printPlanOffer({ args: parsed.value });
}

/**
 * The register row this call takes, through the same decision a Codex seat takes. No `--force` exists here, so a
 * pause, a usage limit and a monthly-spend row all hold; a refusal is printed here.
 *
 * @param home the state home whose plan register is read
 * @returns the routed seat, or undefined once the refusal is printed
 */
async function routeTalkCall({ home }: { home: string }): Promise<CodexSeatRoute | undefined> {
  const routed = await decideTalkSeat({ home, nowIso: new Date().toISOString() });
  if (routed.isErr()) {
    logger.error({ msg: `talk offer: ${talkPlanRefusal({ error: routed.error })}` });
    return undefined;
  }
  return routed.value;
}

/**
 * Route the call, compose it on the routed row, print it. No provider is called.
 *
 * @param args the parsed arguments
 * @returns the process exit code
 */
async function printPlanOffer({ args }: { args: OfferArgs }): Promise<number> {
  const { contextHome, routeHome } = offerHomesOf({ args, home: talkHomeOf({ home: args.home }) });
  // Routed FIRST, before any launch fact or the stored pack is read: a call no register row may pay for does
  // no other work.
  const routed = await routeTalkCall({ home: routeHome });
  if (routed === undefined) {
    return EXIT_ERROR;
  }
  const composed = await composePlanOffer({ args, home: contextHome, reads: productionOfferReads(), routed });
  if (composed.isErr()) {
    logger.error({ msg: `talk offer: ${composed.error.message}` });
    return EXIT_ERROR;
  }
  const { report, stubbedMcpServers } = composed.value;
  if (args.json) {
    logger.out({ line: JSON.stringify(report) });
    return EXIT_OK;
  }
  const { destination } = routed;
  logger.out({
    line: `talk offer: plan-funded ${report.surface === "typed" ? "typed conversation" : `call on ${report.model} (voice ${report.voice})`}, through codex app-server`,
  });
  logger.out({ line: `  backend: ${report.backendModel}` });
  logger.out({ line: `  plan: ${destination.alias} (CODEX_HOME=${destination.codexHome}) — ${routed.why}` });
  logger.out({
    line: `  app-server: ${report.appServer.executable} (${String(stubbedMcpServers)} MCP server(s) stubbed)`,
  });
  printCarried({ report });
  logger.out({ line: `  tools: ${report.tools.join(", ")}` });
  logger.out({ line: `  writers: ${report.writers.join(", ")}` });
  return EXIT_OK;
}

/**
 * The human-readable lines for what rides in at mint: the owner's voice brief, the context pack, where the last calls left
 * off, and the reminder a reopened call carries.
 */
function printCarried({ report }: { report: PlanOfferReport }): void {
  const { continuity, voiceBrief } = report;
  if (voiceBrief.kind === "left-out") {
    logger.out({ line: `  voice brief: left out — ${String(voiceBrief.why)}` });
  } else if (voiceBrief.why !== undefined) {
    logger.out({ line: `  voice brief: NOT READ, any draft is unbriefed — ${voiceBrief.why}` });
  } else {
    logger.out({ line: `  voice brief: ${voiceBrief.kind}, ${String(voiceBrief.bytes)} bytes` });
  }
  if ("leftOut" in report.pack) {
    logger.out({ line: `  context pack: left out — ${report.pack.leftOut}` });
  } else {
    logger.out({
      line: `  context pack: ${String(report.pack.bytes)} bytes, built ${report.pack.builtIso} (${String(report.pack.ageMinutes)} min old)`,
    });
  }
  if (continuity === undefined) {
    logger.out({ line: `  where you left off: left out — ${TEST_INSTANCE_LEFT_OUT}` });
  } else {
    logger.out({
      line: `  where you left off: ${String(continuity.steers)} steer(s), ${String(continuity.typed)} typed turn(s), ${String(continuity.bytes)} bytes${continuity.unread.length === 0 ? "" : `, not read: ${continuity.unread.join(", ")}`}`,
    });
  }
  if (report.reopenReminder !== null) {
    const { previousCallId, previousEndedIso } = report.reopenReminder;
    logger.out({ line: `  reopen: call ${previousCallId} ended ${previousEndedIso}, so a silent opening is reminded` });
  }
}

export const talkOfferCommand = defineCommand({ run: runTalkOffer });
