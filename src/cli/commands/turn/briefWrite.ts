/**
 * The write-and-render tail of `slopweaver turn brief`: build the brief from an already-admitted target and
 * routing input, record the captured ask's lifecycle, write the brief file, and print the rendered brief.
 * Every refusal is decided before this runs, in `./brief.ts`'s `compose`.
 */
import { parsePainPoints, readPainPointsText } from "../../../admit/painPoint.js";
import { logger } from "../../../lib/logger.js";
import { installedTreeRoot } from "../../../lib/pluginRoot.js";
import type { SlackAskLedgers } from "../../../live/ask/ports.js";
import { ensureCapturedAskLifecycle } from "../../../live/ask/store.js";
import { buildTurnRoutingBrief, renderTurnRoutingBrief } from "../../../live/turn/brief.js";
import { writeBrief } from "../../../live/turn/briefStore.js";
import type { routingInputForTurn } from "../../../live/turn/routingContext.js";
import { availableSkills } from "../../../live/turn/skillCatalogue.js";
import { tagDecisionTreeFor } from "../../../live/turn/tagDecisionTreeStore.js";
import type { WitnessJournalPort } from "../../../live/witness/journalStore.js";
import { censusLinesFor } from "../../../route/censusReadings.js";
import type { SkippedCapability, SourceCapability } from "../../../route/profile.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { otherActiveAsksFor, witnessAskContextFor } from "./briefAskContext.js";
import type { BriefTarget } from "./briefTarget.js";

/**
 * Build the brief, write it under `home`, and render it — the tail `compose` shares between its early-refusal
 * checks and the actual write, extracted so `compose` itself stays under the function-length gate.
 *
 * A store that cannot be read or written refuses before the brief file is written: a brief whose ask was never
 * recorded captured would be judged with no ledger behind it.
 *
 * @param askLedgers the ask ledgers the captured event and the asker's other asks go through
 * @param home the resolved state home
 * @param path where to write the brief
 * @param routingInput the routing-judgement input this brief carries
 * @param startedRef the started ref to embed, when one was resolved
 * @param target the brief's target
 * @param unavailableCapabilities capabilities current-truth but unreachable from here
 * @param skippedCapabilities overlay rows declared and unusable, carried into the written brief
 * @param witnessJournal the witness journal port the ask's witness context is read through
 * @returns `EXIT_OK`, or `EXIT_ERROR` once a store refusal is logged
 */
export async function writeAndRenderBrief({
  askLedgers,
  home,
  path,
  ridesOn,
  routingInput,
  skippedCapabilities,
  startedRef,
  target,
  unavailableCapabilities,
  witnessJournal,
}: {
  askLedgers: SlackAskLedgers;
  home: string;
  path: string;
  ridesOn: string | undefined;
  routingInput: ReturnType<typeof routingInputForTurn>;
  skippedCapabilities: readonly SkippedCapability[];
  startedRef: { readonly turnId: string; readonly workingTs: string } | undefined;
  target: BriefTarget;
  unavailableCapabilities: readonly SourceCapability[];
  witnessJournal: WitnessJournalPort;
}): Promise<number> {
  const otherActiveAsks = await otherActiveAsksFor({ askLedgers, home, target });
  if (otherActiveAsks.isErr()) {
    logger.error({ msg: `turn brief: ${otherActiveAsks.error.message}` });
    return EXIT_ERROR;
  }
  const brief = buildTurnRoutingBrief({
    channel: target.channel,
    messageTs: target.messageTs,
    otherActiveAsks: otherActiveAsks.value,
    question: target.text,
    routingInput,
    skippedCapabilities,
    surface: target.surface,
    threadTs: target.threadTs,
    unavailableCapabilities,
    userId: target.userId,
    ...(await witnessAskContextFor({ home, target, witnessJournal })),
    ...(startedRef === undefined ? {} : { started: startedRef }),
    ...(ridesOn === undefined ? {} : { ridesOn }),
  });
  const captured = await ensureCapturedAskLifecycle({
    askIdentity: target,
    asks: askLedgers.asks,
    home,
    surface: target.surface,
    text: target.text,
    userId: target.userId,
  });
  if (captured.isErr()) {
    logger.error({ msg: `turn brief: ${captured.error.message}` });
    return EXIT_ERROR;
  }
  writeBrief({ brief, path });
  printBrief({ brief, home, path, target });
  return EXIT_OK;
}

/**
 * Print a written brief with everything the session reads beside it — the pain points, the skills it can reach,
 * the census lines and the asker's tag decision tree.
 *
 * @param brief the brief just written
 * @param home the resolved state home the overlays are read from
 * @param path where the brief was written, named in the rendering
 * @param target the brief's target, whose question and asker select the overlays
 */
function printBrief({
  brief,
  home,
  path,
  target,
}: {
  brief: ReturnType<typeof buildTurnRoutingBrief>;
  home: string;
  path: string;
  target: BriefTarget;
}): void {
  const painPoints = parsePainPoints({ text: readPainPointsText({ home }) });
  const skills = availableSkills({ home, repoRoot: installedTreeRoot({ importMetaUrl: import.meta.url }) });
  const censusLines = censusLinesFor({ home, question: target.text });
  const tagTree = tagDecisionTreeFor({ home, userId: target.userId });
  for (const line of renderTurnRoutingBrief({ brief, briefPath: path, censusLines, painPoints, skills, tagTree })) {
    logger.out({ line });
  }
}
