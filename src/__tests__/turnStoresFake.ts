/**
 * The turn stores — every per-ask turn record port and the three Slack ask ledgers — over the in-memory fakes, for a
 * unit test. Each register and ledger runs the REAL orchestration (`src/store/keyedRegister.ts`,
 * `src/store/ledgerRegister.ts`) with the domain's REAL import readers and failure factories, so a test that seeds the
 * retired `live/slack/` files under its throwaway home sees exactly what an install with an empty store sees: imported
 * once, then never read. A plain fake, not a mock (`.claude/rules/testing.md`).
 */

import { asksImportFiles, ignoredAsksImportFiles, ignoredConversationsImportFiles } from "../live/ask/askHomeImport.js";
import type { AskLedgerError } from "../live/ask/errors.js";
import { askLedgerFactories, askLedgersOver } from "../live/ask/ports.js";
import {
  type TurnRecordPorts,
  type TurnRecordRegisters,
  type TurnStores,
  turnRecordPortsOver,
} from "../live/turn/ports.js";
import {
  checkpointLogImportFiles,
  progressImportFiles,
  turnJournalImportFiles,
} from "../live/turn/turnLedgerHomeImport.js";
import type { TurnRecordError, TurnRecordRegister } from "../live/turn/turnRecordErrors.js";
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
} from "../live/turn/turnRecordHomeImport.js";
import { rawTurnDocument, turnKeyedFactories, turnLedgerFactories } from "../live/turn/turnRecordStore.js";
import type { KeyedRegisterSeams } from "../store/keyedRegister.js";
import type { LedgerSeams } from "../store/ledgerRegister.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "./keyedRegisterFake.js";
import { type InMemoryLedger, inMemoryLedger } from "./ledgerFake.js";

/** Every fake under the turn stores, so a test can seed, fail or inspect one register. */
export interface TurnStoreFakes {
  readonly dispatches: InMemoryKeyedRegister<unknown, TurnRecordError>;
  readonly markers: InMemoryKeyedRegister<unknown, TurnRecordError>;
  readonly workerSessions: InMemoryKeyedRegister<unknown, TurnRecordError>;
  readonly checkpointDrafts: InMemoryKeyedRegister<unknown, TurnRecordError>;
  readonly checkpointLog: InMemoryLedger<TurnRecordError>;
  readonly detectiveWaves: InMemoryKeyedRegister<unknown, TurnRecordError>;
  readonly reviewRecords: InMemoryKeyedRegister<unknown, TurnRecordError>;
  readonly reviewPackets: InMemoryKeyedRegister<unknown, TurnRecordError>;
  readonly reviewVerdicts: InMemoryKeyedRegister<unknown, TurnRecordError>;
  readonly reviewedAnswers: InMemoryKeyedRegister<unknown, TurnRecordError>;
  readonly progress: InMemoryLedger<TurnRecordError>;
  readonly journal: InMemoryLedger<TurnRecordError>;
  readonly asks: InMemoryLedger<AskLedgerError>;
  readonly ignoredAsks: InMemoryLedger<AskLedgerError>;
  readonly ignoredConversations: InMemoryLedger<AskLedgerError>;
}

/**
 * One per-key turn register over an in-memory store.
 *
 * @param register which register, naming its failures
 * @param readImport its real retired-directory reader
 * @param now the clock rows are stamped with
 * @returns the fake register
 */
function keyed({
  register,
  readImport,
  now,
}: {
  register: TurnRecordRegister;
  readImport: KeyedRegisterSeams<unknown, TurnRecordError>["readImport"];
  now: () => Date;
}): InMemoryKeyedRegister<unknown, TurnRecordError> {
  return inMemoryKeyedRegister({
    decodeStored: rawTurnDocument,
    errors: turnKeyedFactories({ register }),
    now,
    readImport,
    seed: [],
  });
}

/**
 * One turn ledger over an in-memory store.
 *
 * @param register which ledger, naming its failures
 * @param importFiles its real retired-files listing
 * @param now the clock lines are stamped with
 * @returns the fake ledger
 */
function ledger({
  register,
  importFiles,
  now,
}: {
  register: TurnRecordRegister;
  importFiles: LedgerSeams<TurnRecordError>["importFiles"];
  now: () => Date;
}): InMemoryLedger<TurnRecordError> {
  return inMemoryLedger({ errors: turnLedgerFactories({ register }), importFiles, now, seed: [] });
}

/**
 * One port whose every operation is routed to the copy that belongs to the request's `home`.
 *
 * @param of the copy for one home, minted on first use
 * @param pick which port of the copy this delegate stands for
 * @returns the delegating port
 */
function perHomePort<Port extends object>({
  of,
  pick,
}: {
  of: (request: { readonly home: string }) => TurnRecordPorts;
  pick: (ports: TurnRecordPorts) => Port;
}): Port {
  const template = pick(of({ home: "" }));
  const delegate: Record<string, unknown> = {};
  for (const name of Object.keys(template)) {
    delegate[name] = (request: { readonly home: string }): unknown => {
      const method: unknown = Reflect.get(pick(of({ home: request.home })), name);
      if (typeof method !== "function") {
        throw new Error(`perHomePort: ${name} is not a method of the port it delegates to`);
      }
      return Reflect.apply(method, undefined, [request]);
    };
  }
  // `as`: every key of the template port is now a method taking its one request — the port's own shape, rebuilt key
  // for key, which no type guard over an arbitrary `Port` can express.
  // oxlint-disable-next-line no-unsafe-type-assertion
  return delegate as Port;
}

/**
 * Turn record ports over a fresh set of in-memory stores PER HOME — for a suite that mints a home per case but builds
 * its ports once.
 *
 * @param now the clock every row and line is stamped with
 * @returns the delegating ports
 */
export function perHomeTurnRecords({ now }: { now: () => Date }): TurnRecordPorts {
  const byHome = new Map<string, TurnRecordPorts>();
  const of = ({ home }: { readonly home: string }): TurnRecordPorts => {
    const known = byHome.get(home);
    if (known !== undefined) {
      return known;
    }
    const fresh = inMemoryTurnStores({ now }).stores.turnRecords;
    byHome.set(home, fresh);
    return fresh;
  };
  return {
    checkpoints: perHomePort({ of, pick: (ports) => ports.checkpoints }),
    detectiveWaves: perHomePort({ of, pick: (ports) => ports.detectiveWaves }),
    dispatches: perHomePort({ of, pick: (ports) => ports.dispatches }),
    journal: perHomePort({ of, pick: (ports) => ports.journal }),
    markers: perHomePort({ of, pick: (ports) => ports.markers }),
    progress: perHomePort({ of, pick: (ports) => ports.progress }),
    reviews: perHomePort({ of, pick: (ports) => ports.reviews }),
    workerSessions: perHomePort({ of, pick: (ports) => ports.workerSessions }),
  };
}

/**
 * The three Slack ask ledgers over in-memory stores, each with its real retired-file import listing.
 *
 * @param now the clock every line is stamped with
 * @returns the asks, ignored-asks and ignored-conversations fakes
 */
function askLedgerFakes({
  now,
}: {
  now: () => Date;
}): Pick<TurnStoreFakes, "asks" | "ignoredAsks" | "ignoredConversations"> {
  return {
    asks: inMemoryLedger({
      errors: askLedgerFactories({ ledger: "slack-asks" }),
      importFiles: asksImportFiles,
      now,
      seed: [],
    }),
    ignoredAsks: inMemoryLedger({
      errors: askLedgerFactories({ ledger: "slack-ignored-asks" }),
      importFiles: ignoredAsksImportFiles,
      now,
      seed: [],
    }),
    ignoredConversations: inMemoryLedger({
      errors: askLedgerFactories({ ledger: "slack-ignored-conversations" }),
      importFiles: ignoredConversationsImportFiles,
      now,
      seed: [],
    }),
  };
}

/**
 * Fresh, empty in-memory turn stores.
 *
 * @param now the clock every row and line is stamped with
 * @returns the stores a deps object carries, and the fakes under them
 */
export function inMemoryTurnStores({ now }: { now: () => Date }): {
  readonly stores: TurnStores;
  readonly fakes: TurnStoreFakes;
} {
  const fakes: TurnStoreFakes = {
    ...askLedgerFakes({ now }),
    checkpointDrafts: keyed({ now, readImport: checkpointDraftsImport, register: "slack-checkpoint-drafts" }),
    checkpointLog: ledger({ importFiles: checkpointLogImportFiles, now, register: "slack-checkpoint-log" }),
    detectiveWaves: keyed({ now, readImport: detectiveWavesImport, register: "slack-detective-waves" }),
    dispatches: keyed({ now, readImport: dispatchesImport, register: "slack-dispatches" }),
    journal: ledger({ importFiles: turnJournalImportFiles, now, register: "slack-turn-journal" }),
    markers: keyed({ now, readImport: turnMarkersImport, register: "slack-turn-markers" }),
    progress: ledger({ importFiles: progressImportFiles, now, register: "slack-progress" }),
    reviewedAnswers: keyed({ now, readImport: reviewedAnswersImport, register: "slack-reviewed-answers" }),
    reviewPackets: keyed({ now, readImport: reviewPacketsImport, register: "slack-review-packets" }),
    reviewRecords: keyed({ now, readImport: reviewRecordsImport, register: "slack-review-records" }),
    reviewVerdicts: keyed({ now, readImport: reviewVerdictsImport, register: "slack-review-verdicts" }),
    workerSessions: keyed({ now, readImport: workerSessionsImport, register: "slack-worker-sessions" }),
  };
  const registers: TurnRecordRegisters = {
    checkpointDrafts: fakes.checkpointDrafts,
    checkpointLog: fakes.checkpointLog,
    detectiveWaves: fakes.detectiveWaves,
    dispatches: fakes.dispatches,
    journal: fakes.journal,
    markers: fakes.markers,
    progress: fakes.progress,
    reviews: {
      packets: fakes.reviewPackets,
      records: fakes.reviewRecords,
      reviewedAnswers: fakes.reviewedAnswers,
      verdicts: fakes.reviewVerdicts,
    },
    workerSessions: fakes.workerSessions,
  };
  return {
    fakes,
    stores: {
      askLedgers: askLedgersOver({
        asks: fakes.asks,
        ignoredAsks: fakes.ignoredAsks,
        ignoredConversations: fakes.ignoredConversations,
      }),
      turnRecords: turnRecordPortsOver({ registers }),
    },
  };
}
