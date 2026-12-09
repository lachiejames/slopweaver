/**
 * The six small hand-step registers over in-memory stores, for unit tests: the REAL ports and register orchestration
 * with each domain's real retired-file import and decoder, the database alone swapped (`./singletonRegisterFixture.ts`).
 * Each register keeps its own in-memory store, because each is its own `singleton_register` row and a store here is
 * one row per home: a test that seeds a row, or reads one back, passes that register's port its own store.
 *
 * The `unavailable…()` ports answer every operation with the domain's own store refusal, so a test proves a caller
 * never reads an outage as "not snoozed", "unmuted" or "nothing pushed".
 */
import { type LaterPressPort, laterPressDomainSeams, laterPressPortOver } from "../hand/laterPressStore.js";
import { type PushLedgerPort, pushLedgerDomainSeams, pushLedgerPortOver } from "../hand/push/ledgerStore.js";
import { type SnoozeStorePort, snoozeStoreDomainSeams, snoozeStorePortOver } from "../hand/snoozeStorePort.js";
import type { HandStatePorts } from "../hand/statePorts.js";
import {
  type FleetHealthShownPort,
  fleetHealthShownDomainSeams,
  fleetHealthShownPortOver,
} from "../monitor/fleetHealthShownStore.js";
import {
  ESCALATION_HOLD_ANSWERS,
  type KindAnswerDomain,
  type KindAnswerStorePort,
  kindAnswerDomainSeams,
  kindAnswerStorePortOver,
  NOTE_MUTE_ANSWERS,
} from "../monitor/kindAnswerStore.js";
import type { MonitorStatePorts } from "../monitor/statePorts.js";
import { singletonRegister } from "../store/singletonRegister.js";
import {
  type MemorySingletonStore,
  memorySingletonRegisterSeams,
  memorySingletonStore,
  unavailableSingletonRegisterSeams,
} from "./singletonRegisterFixture.js";

/** The six ports, as the dependencies that carry them name them. */
export type HandSingletonPorts = HandStatePorts & MonitorStatePorts;

/**
 * The push ledger over an in-memory store.
 *
 * @param store the store, so a test can seed or read the row; omitted, a fresh empty one
 * @returns the port
 */
export function memoryPushLedgerPort({
  store = memorySingletonStore(),
}: { store?: MemorySingletonStore } = {}): PushLedgerPort {
  return pushLedgerPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...pushLedgerDomainSeams(), store }) }),
  });
}

/**
 * The snooze store over an in-memory store.
 *
 * @param store the store, so a test can seed or read the row; omitted, a fresh empty one
 * @returns the port
 */
export function memorySnoozeStorePort({
  store = memorySingletonStore(),
}: { store?: MemorySingletonStore } = {}): SnoozeStorePort {
  return snoozeStorePortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...snoozeStoreDomainSeams(), store }) }),
  });
}

/**
 * The Later presses over an in-memory store.
 *
 * @param store the store, so a test can seed or read the row; omitted, a fresh empty one
 * @returns the port
 */
export function memoryLaterPressPort({
  store = memorySingletonStore(),
}: { store?: MemorySingletonStore } = {}): LaterPressPort {
  return laterPressPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...laterPressDomainSeams(), store }) }),
  });
}

/**
 * One kind answer over an in-memory store.
 *
 * @param domain which kind answer
 * @param store the store, so a test can seed or read the row; omitted, a fresh empty one
 * @returns the port
 */
export function memoryKindAnswerStorePort<T>({
  domain,
  store = memorySingletonStore(),
}: {
  domain: KindAnswerDomain<T>;
  store?: MemorySingletonStore;
}): KindAnswerStorePort<T> {
  return kindAnswerStorePortOver({
    domain,
    register: singletonRegister({
      seams: memorySingletonRegisterSeams({ ...kindAnswerDomainSeams({ domain }), store }),
    }),
  });
}

/**
 * The fleet-health memory over an in-memory store.
 *
 * @param store the store, so a test can seed or read the row; omitted, a fresh empty one
 * @returns the port
 */
export function memoryFleetHealthShownPort({
  store = memorySingletonStore(),
}: {
  store?: MemorySingletonStore;
} = {}): FleetHealthShownPort {
  return fleetHealthShownPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...fleetHealthShownDomainSeams(), store }) }),
  });
}

/** This test file's one in-memory store per register, so every port {@link memoryHandStatePorts} builds shares them. */
const FILE_STORES = {
  escalationHolds: memorySingletonStore(),
  fleetHealthShown: memorySingletonStore(),
  laterPresses: memorySingletonStore(),
  noteMutes: memorySingletonStore(),
  pushLedger: memorySingletonStore(),
  snoozes: memorySingletonStore(),
} as const;

/**
 * The six ports over this test FILE's in-memory stores, keyed by home as the store's rows are: every dependency object
 * a case builds for its own throwaway home sees the same rows, so a verb run twice remembers its snooze or its mute,
 * and a case reads what a verb wrote back through a port this returns.
 *
 * @returns the ports a `HandDeps`, a note raise or a monitor pass is handed
 */
export function memoryHandStatePorts(): HandSingletonPorts {
  return {
    escalationHolds: memoryKindAnswerStorePort({ domain: ESCALATION_HOLD_ANSWERS, store: FILE_STORES.escalationHolds }),
    fleetHealthShown: memoryFleetHealthShownPort({ store: FILE_STORES.fleetHealthShown }),
    laterPresses: memoryLaterPressPort({ store: FILE_STORES.laterPresses }),
    noteMutes: memoryKindAnswerStorePort({ domain: NOTE_MUTE_ANSWERS, store: FILE_STORES.noteMutes }),
    pushLedger: memoryPushLedgerPort({ store: FILE_STORES.pushLedger }),
    snoozes: memorySnoozeStorePort({ store: FILE_STORES.snoozes }),
  };
}

/**
 * All six ports over a store that cannot be opened: every operation answers its domain's own store refusal, and the
 * retired files are still each domain's real read, so a test can prove an outage never falls back to them.
 *
 * @returns the ports
 */
export function unavailableHandSingletonPorts(): HandSingletonPorts {
  return {
    escalationHolds: kindAnswerStorePortOver({
      domain: ESCALATION_HOLD_ANSWERS,
      register: singletonRegister({
        seams: unavailableSingletonRegisterSeams(kindAnswerDomainSeams({ domain: ESCALATION_HOLD_ANSWERS })),
      }),
    }),
    fleetHealthShown: fleetHealthShownPortOver({
      register: singletonRegister({ seams: unavailableSingletonRegisterSeams(fleetHealthShownDomainSeams()) }),
    }),
    laterPresses: laterPressPortOver({
      register: singletonRegister({ seams: unavailableSingletonRegisterSeams(laterPressDomainSeams()) }),
    }),
    noteMutes: kindAnswerStorePortOver({
      domain: NOTE_MUTE_ANSWERS,
      register: singletonRegister({
        seams: unavailableSingletonRegisterSeams(kindAnswerDomainSeams({ domain: NOTE_MUTE_ANSWERS })),
      }),
    }),
    pushLedger: pushLedgerPortOver({
      register: singletonRegister({ seams: unavailableSingletonRegisterSeams(pushLedgerDomainSeams()) }),
    }),
    snoozes: snoozeStorePortOver({
      register: singletonRegister({ seams: unavailableSingletonRegisterSeams(snoozeStoreDomainSeams()) }),
    }),
  };
}
