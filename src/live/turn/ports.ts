/**
 * The turn lane's per-ask records as ports over the store, travelling together as {@link TurnRecordPorts} — built once
 * at a composition root by {@link turnRecordPorts} and handed down, beside the ask ledgers, as ONE required field
 * (`stores: TurnStores`).
 *
 * | Port | Store |
 * |---|---|
 * | `dispatches` | keyed `slack-dispatches` |
 * | `markers` | keyed `slack-turn-markers` |
 * | `workerSessions` | keyed `slack-worker-sessions` (indexed by `sessionId`) |
 * | `checkpoints` | keyed `slack-checkpoint-drafts` + ledger `slack-checkpoint-log` |
 * | `reviews` | keyed `slack-review-records`, `slack-review-packets`, `slack-review-verdicts`, `slack-reviewed-answers` |
 * | `progress` | ledger `slack-progress` |
 * | `journal` | ledger `slack-turn-journal` |
 * | `detectiveWaves` | keyed `slack-detective-waves` |
 *
 * Every key is the file-name stem the record had under `live/slack/` (`<channel>-<messageTs>`), and every register
 * imports its retired directory once (`./turnRecordHomeImport.ts`). A unit test builds the same ports over the in-memory
 * fakes with {@link turnRecordPortsOver}; production never defaults a port.
 */
import { type SlackAskLedgers, slackAskLedgers } from "../ask/ports.js";
import { type CheckpointPort, checkpointPortOver } from "./checkpointStore.js";
import { type DetectiveWavePort, detectiveWavePortOver } from "./detectiveWaveStore.js";
import { type DispatchRecordPort, dispatchRecordPortOver } from "./dispatchStore.js";
import { type ProgressLogPort, progressLogPortOver } from "./progressLog.js";
import { type ReviewPort, type ReviewRegisters, reviewPortOver } from "./reviewPort.js";
import { type TurnJournalPort, turnJournalPortOver } from "./turnJournalStore.js";
import { checkpointLogImportFiles, progressImportFiles, turnJournalImportFiles } from "./turnLedgerHomeImport.js";
import { type TurnMarkerPort, turnMarkerPortOver } from "./turnMarkerStore.js";
import {
  checkpointDraftsImport,
  detectiveWavesImport,
  dispatchesImport,
  reviewedAnswersImport,
  reviewPacketsImport,
  reviewRecordsImport,
  reviewVerdictsImport,
  turnMarkersImport,
  workerSessionsImport,
} from "./turnRecordHomeImport.js";
import { productionTurnKeyed, productionTurnLedger, type TurnKeyedOps, type TurnLedgerOps } from "./turnRecordStore.js";
import { type WorkerSessionPort, workerSessionPortOver } from "./workerSessionStore.js";

/** Every per-ask turn record port. */
export interface TurnRecordPorts {
  readonly dispatches: DispatchRecordPort;
  readonly markers: TurnMarkerPort;
  readonly workerSessions: WorkerSessionPort;
  readonly checkpoints: CheckpointPort;
  readonly reviews: ReviewPort;
  readonly progress: ProgressLogPort;
  readonly journal: TurnJournalPort;
  readonly detectiveWaves: DetectiveWavePort;
}

/** The turn records and the ask ledgers they are bound to, passed as one field through every turn deps object. */
export interface TurnStores {
  readonly turnRecords: TurnRecordPorts;
  readonly askLedgers: SlackAskLedgers;
}

/** The registers and ledgers the turn record ports sit over. */
export interface TurnRecordRegisters {
  readonly dispatches: TurnKeyedOps;
  readonly markers: TurnKeyedOps;
  readonly workerSessions: TurnKeyedOps;
  readonly checkpointDrafts: TurnKeyedOps;
  readonly checkpointLog: TurnLedgerOps;
  readonly detectiveWaves: TurnKeyedOps;
  readonly reviews: ReviewRegisters;
  readonly progress: TurnLedgerOps;
  readonly journal: TurnLedgerOps;
}

/**
 * The turn record ports over whichever registers and ledgers they are handed.
 *
 * @param registers the operations each port sits over — production's, or a unit test's in-memory fakes
 * @returns the ports
 */
export function turnRecordPortsOver({ registers }: { registers: TurnRecordRegisters }): TurnRecordPorts {
  return {
    checkpoints: checkpointPortOver({ drafts: registers.checkpointDrafts, log: registers.checkpointLog }),
    detectiveWaves: detectiveWavePortOver({ register: registers.detectiveWaves }),
    dispatches: dispatchRecordPortOver({ register: registers.dispatches }),
    journal: turnJournalPortOver({ ledger: registers.journal }),
    markers: turnMarkerPortOver({ register: registers.markers }),
    progress: progressLogPortOver({ ledger: registers.progress }),
    reviews: reviewPortOver({ registers: registers.reviews }),
    workerSessions: workerSessionPortOver({ register: registers.workerSessions }),
  };
}

/**
 * The production registers and ledgers, each over the store the home selects.
 *
 * @returns the operations
 */
function productionTurnRecordRegisters(): TurnRecordRegisters {
  return {
    checkpointDrafts: productionTurnKeyed({ readImport: checkpointDraftsImport, register: "slack-checkpoint-drafts" }),
    checkpointLog: productionTurnLedger({ importFiles: checkpointLogImportFiles, register: "slack-checkpoint-log" }),
    detectiveWaves: productionTurnKeyed({ readImport: detectiveWavesImport, register: "slack-detective-waves" }),
    dispatches: productionTurnKeyed({ readImport: dispatchesImport, register: "slack-dispatches" }),
    journal: productionTurnLedger({ importFiles: turnJournalImportFiles, register: "slack-turn-journal" }),
    markers: productionTurnKeyed({ readImport: turnMarkersImport, register: "slack-turn-markers" }),
    progress: productionTurnLedger({ importFiles: progressImportFiles, register: "slack-progress" }),
    reviews: {
      packets: productionTurnKeyed({ readImport: reviewPacketsImport, register: "slack-review-packets" }),
      records: productionTurnKeyed({ readImport: reviewRecordsImport, register: "slack-review-records" }),
      reviewedAnswers: productionTurnKeyed({ readImport: reviewedAnswersImport, register: "slack-reviewed-answers" }),
      verdicts: productionTurnKeyed({ readImport: reviewVerdictsImport, register: "slack-review-verdicts" }),
    },
    workerSessions: productionTurnKeyed({ readImport: workerSessionsImport, register: "slack-worker-sessions" }),
  };
}

/**
 * The production turn record ports, built once at a composition root.
 *
 * @returns every port over the store
 */
export function turnRecordPorts(): TurnRecordPorts {
  return turnRecordPortsOver({ registers: productionTurnRecordRegisters() });
}

/**
 * The production turn stores — the record ports and the ask ledgers — built once at a composition root.
 *
 * @returns both, over the store
 */
export function turnStores(): TurnStores {
  return { askLedgers: slackAskLedgers(), turnRecords: turnRecordPorts() };
}
