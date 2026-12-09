/**
 * The scheduled recovery sweep's store ports over in-memory stores, one set PER HOME: a test that mints a throwaway home
 * per case gets a fresh ask ledger, placement journal and cadence row without building ports per case. The real ports
 * and orchestration run over the in-memory ledger and register fakes; only the database is swapped. A plain fake, not a
 * mock (`.claude/rules/testing.md`).
 */
import type { RecoverPorts } from "../cli/commands/listen/recoverPorts.js";
import type { SupervisorEventPort } from "../events/store.js";
import type { IgnoreLedgerPort, SlackAskLedgers } from "../live/ask/ports.js";
import {
  type RecoverySweepPort,
  recoverySweepDomainSeams,
  recoverySweepPortOver,
} from "../live/listen/recoverScheduleStore.js";
import { PlacementJournalErrors } from "../live/slack/placementErrors.js";
import { placementImportFiles } from "../live/slack/placementHomeImport.js";
import { type PlacementJournalPort, placementJournalPortOver } from "../live/slack/placementJournal.js";
import { singletonRegister } from "../store/singletonRegister.js";
import { inMemoryAskLedgers } from "./askLedgersFake.js";
import { inMemoryLedger } from "./ledgerFake.js";
import { memorySingletonRegisterSeams, memorySingletonStore } from "./singletonRegisterFixture.js";
import { inMemorySupervisorEvents } from "./supervisorEventFake.js";
import { perHomeTurnRecords } from "./turnStoresFake.js";

/** One home's worth of fakes. */
interface HomeFakes {
  readonly asks: ReturnType<typeof inMemoryAskLedgers>;
  readonly events: SupervisorEventPort;
  readonly placements: PlacementJournalPort;
  readonly recoverySweep: RecoverySweepPort;
}

/** One home's fresh, empty fakes. */
function freshHomeFakes(): HomeFakes {
  return {
    asks: inMemoryAskLedgers(),
    events: inMemorySupervisorEvents().port,
    placements: placementJournalPortOver({
      ledger: inMemoryLedger({
        errors: {
          alreadyAppended: ({ uniqueKey }) =>
            PlacementJournalErrors.rowRefused({ detail: `key ${uniqueKey} is taken` }),
          importUnreadable: PlacementJournalErrors.importUnreadable,
          lineInvalid: PlacementJournalErrors.rowRefused,
          storeUnavailable: PlacementJournalErrors.storeUnavailable,
        },
        importFiles: placementImportFiles,
        now: () => new Date("2026-12-01T00:00:00.000Z"),
        seed: [],
      }),
    }),
    recoverySweep: recoverySweepPortOver({
      register: singletonRegister({
        seams: memorySingletonRegisterSeams({ ...recoverySweepDomainSeams(), store: memorySingletonStore() }),
      }),
    }),
  };
}

/**
 * Build the per-home delegating ports.
 *
 * @returns ports whose every operation runs against the fakes of the `home` it is given, minted on first use
 */
export function perHomeRecoverPorts(): RecoverPorts {
  const byHome = new Map<string, HomeFakes>();
  const of = ({ home }: { home: string }): HomeFakes => {
    const known = byHome.get(home);
    if (known !== undefined) {
      return known;
    }
    const fresh = freshHomeFakes();
    byHome.set(home, fresh);
    return fresh;
  };
  const ignore = ({ pick }: { pick: (fakes: HomeFakes) => IgnoreLedgerPort }): IgnoreLedgerPort => ({
    append: (request) => pick(of({ home: request.home })).append(request),
    readAllText: (request) => pick(of({ home: request.home })).readAllText(request),
  });
  const askLedgers: SlackAskLedgers = {
    asks: {
      append: (request) => of({ home: request.home }).asks.ledgers.asks.append(request),
      ensureCaptured: (request) => of({ home: request.home }).asks.ledgers.asks.ensureCaptured(request),
      readAll: (request) => of({ home: request.home }).asks.ledgers.asks.readAll(request),
      readAsk: (request) => of({ home: request.home }).asks.ledgers.asks.readAsk(request),
    },
    ignoredAsks: ignore({ pick: (fakes) => fakes.asks.ledgers.ignoredAsks }),
    ignoredConversations: ignore({ pick: (fakes) => fakes.asks.ledgers.ignoredConversations }),
  };
  return {
    askLedgers,
    events: {
      advanceCursor: (request) => of({ home: request.home }).events.advanceCursor(request),
      append: (request) => of({ home: request.home }).events.append(request),
      readAfter: (request) => of({ home: request.home }).events.readAfter(request),
      readCursor: (request) => of({ home: request.home }).events.readCursor(request),
      readTail: (request) => of({ home: request.home }).events.readTail(request),
    },
    placements: {
      append: (request) => of({ home: request.home }).placements.append(request),
      read: (request) => of({ home: request.home }).placements.read(request),
    },
    recoverySweep: {
      read: (request) => of({ home: request.home }).recoverySweep.read(request),
      write: (request) => of({ home: request.home }).recoverySweep.write(request),
    },
    turnRecords: perHomeTurnRecords({ now: () => new Date("2026-12-01T00:00:00.000Z") }),
  };
}
