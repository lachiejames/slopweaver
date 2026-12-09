/**
 * One scheduled sweep's CLASSIFY stage: build the classification context from the ignore stores and the ask
 * lifecycle, scan the window (`./scheduledScan.ts`), and classify every candidate the scan found. Split out of
 * `./scheduledRecover.ts`, whose own header carries why a partial scan captures nothing; this module only ever
 * classifies, and capture stays with the sweep.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { SlackApi } from "../../../corpus/slack/fetch.js";
import { readAskContext } from "../../../live/ask/askContext.js";
import type { AskLedgerError } from "../../../live/ask/errors.js";
import { foldAskLifecycle, terminalAskEventsByKey } from "../../../live/ask/lifecycle.js";
import type { SlackAskLedgers } from "../../../live/ask/ports.js";
import { type RecoveryReport, recoveryReport } from "../../../live/listen/recover.js";
import type { ClassificationContext } from "../../../live/listen/recoverForegroundMessages.js";
import type { RecoveryWindow } from "../../../live/listen/recoverSchedule.js";
import type { RecoveryThreadCheckpoints } from "../../../live/listen/recoverThreads.js";
import { chromeFromProfile } from "../slack/wiring.js";
import { type ScheduledIncidentDetect, scanWorkspace, type WorkspaceScan } from "./scheduledScan.js";

/**
 * Scan the window, then classify every candidate it found against the reply-eligible channels.
 *
 * @param api the Slack read seam
 * @param botUserId the bot's own Slack USER id
 * @param channels the channels the bot may answer in — reply eligibility, never scan breadth
 * @param home the Slopweaver home
 * @param incidents the live-incident seam, handed every discovered channel
 * @param nowMs the sweep's instant, epoch milliseconds
 * @param threadCheckpoints recovery's own known-thread inventory, before this sweep
 * @param window the sweep's own window
 * @param selfBotId this install's own `bot_id`, or `undefined` when it is not yet known
 * @returns the classified report, the underlying workspace scan, and the context both it and the stranded
 *   lane classify against
 */
export async function classifyWorkspace({
  api,
  askLedgers,
  botUserId,
  channels,
  home,
  incidents,
  nowMs,
  threadCheckpoints,
  window,
  selfBotId,
}: {
  api: Pick<SlackApi, "history" | "replies" | "listChannels">;
  askLedgers: SlackAskLedgers;
  botUserId: string;
  channels: readonly string[];
  home: string;
  incidents: ScheduledIncidentDetect;
  nowMs: number;
  threadCheckpoints: RecoveryThreadCheckpoints;
  window: RecoveryWindow;
  selfBotId: string | undefined;
}): Promise<
  Result<
    {
      readonly classification: ClassificationContext;
      readonly report: RecoveryReport;
      readonly scan: WorkspaceScan;
    },
    AskLedgerError
  >
> {
  const context = await readAskContext({ askLedgers, home });
  if (context.isErr()) {
    return err(context.error);
  }
  const { events, ignoredAsks: ignored, ignoredConversations } = context.value;
  const lifecycles = foldAskLifecycle({ events });
  const terminalByAsk = terminalAskEventsByKey({ events });
  const classification: ClassificationContext = {
    allowedChannels: channels,
    botUserId,
    cardEventType: chromeFromProfile({ home }).metadataEventType,
    ignored,
    ignoredConversations,
    lifecycles,
    since: window.sinceIso,
    terminalByAsk,
  };
  const scan = await scanWorkspace({ api, classification, incidents, nowMs, selfBotId, threadCheckpoints, window });
  // Spread rather than restated: `ClassificationContext` IS the bag `recoveryReport` classifies with, and a
  // ninth field listed in one place and forgotten in the other is how a whole exclusion goes silent.
  const report = recoveryReport({ ...classification, candidates: scan.candidates });
  return ok({ classification, report, scan });
}
