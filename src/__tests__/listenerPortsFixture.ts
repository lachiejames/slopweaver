/**
 * The listener's three ports over in-memory stores, for unit tests: the REAL port code, the REAL decoders and the REAL
 * retired-file imports, with only the database swapped (`./ledgerFake.ts`, `./singletonRegisterFixture.ts`). A test that
 * seeds the retired file under its throwaway home sees exactly what an install with an empty store sees.
 */
import type { ListenerStateError } from "../live/listen/supervise/errors.js";
import { listenerArmsImportFiles, listenerCapturesImportFiles } from "../live/listen/supervise/listenerHomeImport.js";
import {
  type ListenerPorts,
  listenerArmLedgerErrors,
  listenerArmPortOver,
  listenerCaptureLedgerErrors,
  listenerCapturePortOver,
  listenerConnectionDomainSeams,
  listenerConnectionPortOver,
} from "../live/listen/supervise/ports.js";
import { singletonRegister } from "../store/singletonRegister.js";
import { type InMemoryLedger, inMemoryLedger } from "./ledgerFake.js";
import {
  type MemorySingletonStore,
  memorySingletonRegisterSeams,
  memorySingletonStore,
  unavailableSingletonRegisterSeams,
} from "./singletonRegisterFixture.js";
import { type InMemorySupervisorEvents, inMemorySupervisorEvents } from "./supervisorEventFake.js";

/** The ports, and the in-memory stores a test seeds and reads back. */
export interface MemoryListenerPorts {
  readonly ports: ListenerPorts;
  readonly arms: InMemoryLedger<ListenerStateError>;
  readonly captures: InMemoryLedger<ListenerStateError>;
  readonly connections: MemorySingletonStore;
  readonly events: InMemorySupervisorEvents;
}

/**
 * The listener's ports over in-memory stores.
 *
 * @param now the clock every stored line is stamped with
 * @param armSeed lines the arm journal already holds, appended in order
 * @returns the ports and their stores
 */
export function memoryListenerPorts({
  now,
  armSeed = [],
}: {
  now: () => Date;
  armSeed?: readonly string[];
}): MemoryListenerPorts {
  const arms = inMemoryLedger<ListenerStateError>({
    errors: listenerArmLedgerErrors(),
    importFiles: listenerArmsImportFiles,
    now,
    seed: armSeed.map((line) => ({ line, stream: "" })),
  });
  const captures = inMemoryLedger<ListenerStateError>({
    errors: listenerCaptureLedgerErrors(),
    importFiles: listenerCapturesImportFiles,
    now,
    seed: [],
  });
  const connections = memorySingletonStore();
  const events = inMemorySupervisorEvents({ now });
  return {
    arms,
    captures,
    connections,
    events,
    ports: {
      arms: listenerArmPortOver({ ledger: arms }),
      captures: listenerCapturePortOver({ ledger: captures }),
      events: events.port,
      connections: listenerConnectionPortOver({
        register: singletonRegister({
          seams: memorySingletonRegisterSeams({ ...listenerConnectionDomainSeams(), store: connections }),
        }),
      }),
    },
  };
}

/**
 * The connection port over a store that cannot be opened.
 *
 * @returns a port every operation of which answers `LISTENER_STATE_STORE_UNAVAILABLE`
 */
export function unavailableListenerConnectionPort(): ListenerPorts["connections"] {
  return listenerConnectionPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(listenerConnectionDomainSeams()) }),
  });
}
