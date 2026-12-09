/**
 * The store ports one scheduled recovery sweep reads and writes, built once at the verb and handed down as ONE
 * required field: the three Slack ask ledgers, the placement journal, and the sweep's own cadence row.
 */
import { type SupervisorEventPort, supervisorEventPort } from "../../../events/store.js";
import { type SlackAskLedgers, slackAskLedgers } from "../../../live/ask/ports.js";
import { type RecoverySweepPort, recoverySweepPort } from "../../../live/listen/recoverScheduleStore.js";
import { type PlacementJournalPort, placementJournalPort } from "../../../live/slack/placementJournal.js";
import { type TurnRecordPorts, turnRecordPorts } from "../../../live/turn/ports.js";

/** What a recovery sweep reads and writes in the store. */
export interface RecoverPorts {
  readonly askLedgers: SlackAskLedgers;
  readonly events: SupervisorEventPort;
  readonly placements: PlacementJournalPort;
  readonly recoverySweep: RecoverySweepPort;
  /** The per-ask turn records the stranded lane reads a dispatch record and a review posture from. */
  readonly turnRecords: TurnRecordPorts;
}

/**
 * The production ports, built once at the verb.
 *
 * @returns the three ports over the store
 */
export function recoverPorts(): RecoverPorts {
  return {
    askLedgers: slackAskLedgers(),
    events: supervisorEventPort(),
    placements: placementJournalPort(),
    recoverySweep: recoverySweepPort(),
    turnRecords: turnRecordPorts(),
  };
}
