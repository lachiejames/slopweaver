/**
 * The merge hold over in-memory stores, for unit tests: the REAL ports (`src/outbound/github/mergeHoldStore.ts`,
 * `holdLedgerStore.ts`) and the real register orchestration with the real retired-file imports, the database alone
 * swapped (`./singletonRegisterFixture.ts`, `./ledgerFake.ts`). Plain fakes, not mocks (`.claude/rules/testing.md`).
 *
 * {@link memoryMergeHoldDeps} builds a whole `MergeHoldDeps` over them, so a harness for any verb that reads the
 * hold (`merge`, `enqueue`, `push`, `lap`) seeds holds once and reads back what was written, journalled and
 * published.
 */
import type { MergeHoldDeps } from "../cli/commands/github/holdDeps.js";
import type { Measured } from "../measurement/status.js";
import { HOLD_LEDGER_ERRORS, type HoldLedgerPort, holdLedgerPortOver } from "../outbound/github/holdLedgerStore.js";
import { type MergeHold, mergeHoldDocument } from "../outbound/github/mergeHold.js";
import type { MergeHoldStoreError } from "../outbound/github/mergeHoldErrors.js";
import { holdLedgerImportFiles } from "../outbound/github/mergeHoldHomeImport.js";
import { type MergeHoldPort, mergeHoldDomainSeams, mergeHoldPortOver } from "../outbound/github/mergeHoldStore.js";
import { singletonRegister } from "../store/singletonRegister.js";
import { type InMemoryLedger, inMemoryLedger } from "./ledgerFake.js";
import {
  type MemorySingletonStore,
  memorySingletonRegisterSeams,
  memorySingletonStore,
  unavailableSingletonRegisterSeams,
} from "./singletonRegisterFixture.js";
import { type InMemorySupervisorEvents, inMemorySupervisorEvents } from "./supervisorEventFake.js";

/** The fixed instant every fake journal line is stamped with. */
const HOLD_FAKE_NOW = new Date("2026-08-28T00:00:00.000Z");

/** The hold register's port, and the in-memory store under it so a test can seed or read the row. */
export interface InMemoryMergeHolds {
  readonly port: MergeHoldPort;
  readonly store: MemorySingletonStore;
}

/**
 * The hold register over an in-memory store, optionally with one home's row already holding `holds`.
 *
 * @param seed the home and holds whose row exists before any operation, at revision 1; omitted, no row
 * @returns the port and its store
 */
export function inMemoryMergeHolds({
  seed,
}: { seed?: { readonly home: string; readonly holds: readonly MergeHold[] } } = {}): InMemoryMergeHolds {
  const store = memorySingletonStore();
  if (seed !== undefined) {
    store.rows.set(seed.home, { document: mergeHoldDocument({ holds: seed.holds }), revision: 1 });
  }
  const port = mergeHoldPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...mergeHoldDomainSeams(), store }) }),
  });
  return { port, store };
}

/**
 * The hold register over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `MERGE_HOLD_STORE_UNAVAILABLE`
 */
export function unavailableMergeHoldPort(): MergeHoldPort {
  return mergeHoldPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(mergeHoldDomainSeams()) }),
  });
}

/** The journal's port, and the in-memory ledger under it so a test can inspect or break it. */
export interface InMemoryHoldLedger {
  readonly port: HoldLedgerPort;
  readonly ledger: InMemoryLedger<MergeHoldStoreError>;
}

/**
 * The hold journal over an empty in-memory ledger, importing the home's retired `hold-ledger.jsonl` once.
 *
 * @returns the port and its ledger
 */
export function inMemoryHoldLedger(): InMemoryHoldLedger {
  const ledger = inMemoryLedger<MergeHoldStoreError>({
    errors: HOLD_LEDGER_ERRORS,
    importFiles: holdLedgerImportFiles,
    now: () => HOLD_FAKE_NOW,
    seed: [],
  });
  return { ledger, port: holdLedgerPortOver({ ledger }) };
}

/** A whole set of hold edges over in-memory stores, with every store exposed for assertions. */
export interface MemoryMergeHoldDeps {
  readonly deps: MergeHoldDeps;
  readonly holds: InMemoryMergeHolds;
  readonly holdLedger: InMemoryHoldLedger;
  readonly events: InMemorySupervisorEvents;
  /** Every line written through `out`, in order. */
  readonly lines: string[];
}

/**
 * Hold edges over in-memory stores, seeded with the holds standing in `home`.
 *
 * @param home the home every operation addresses, and whose retired files the imports consult
 * @param holds the holds standing before the run; an empty list seeds no row at all
 * @param nowIso the clock every call reads
 * @param sessionId this session's id, for a placement's `holder`
 * @param holderLive the liveness verdict every holder gets
 * @returns the edges and the stores under them
 */
export function memoryMergeHoldDeps({
  home,
  holds = [],
  nowIso,
  sessionId = undefined,
  holderLive = { known: false, why: "this fake asks no registry" },
}: {
  home: string;
  holds?: readonly MergeHold[];
  nowIso: string;
  sessionId?: string | undefined;
  holderLive?: Measured<boolean>;
}): MemoryMergeHoldDeps {
  const register = holds.length === 0 ? inMemoryMergeHolds() : inMemoryMergeHolds({ seed: { holds, home } });
  const journal = inMemoryHoldLedger();
  const events = inMemorySupervisorEvents();
  const lines: string[] = [];
  return {
    deps: {
      events: events.port,
      holdLedger: journal.port,
      holderLive: () => holderLive,
      holds: register.port,
      nowIso: () => nowIso,
      out: ({ line }) => {
        lines.push(line);
      },
      sessionId: () => sessionId,
    },
    events,
    holdLedger: journal,
    holds: register,
    lines,
  };
}
