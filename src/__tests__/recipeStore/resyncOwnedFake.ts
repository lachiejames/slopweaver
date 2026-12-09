/**
 * The resync ownership port over an in-memory store, for unit tests: the REAL port and register orchestration with the
 * REAL one-time import of `live/recipe/resync-owned.json`, the database alone swapped (`../singletonRegisterFixture.ts`).
 */
import {
  type ResyncOwnedPort,
  resyncOwnedDomainSeams,
  resyncOwnedPortOver,
} from "../../live/resync/resyncOwnedPort.js";
import { singletonRegister } from "../../store/singletonRegister.js";
import {
  type MemorySingletonStore,
  memorySingletonRegisterSeams,
  memorySingletonStore,
  unavailableSingletonRegisterSeams,
} from "../singletonRegisterFixture.js";

/**
 * The ownership port over an in-memory store.
 *
 * @param store the in-memory store, so a test can seed a row or read it back; a fresh empty one otherwise
 * @returns the port
 */
export function memoryResyncOwnedPort({
  store = memorySingletonStore(),
}: {
  store?: MemorySingletonStore;
} = {}): ResyncOwnedPort {
  return resyncOwnedPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...resyncOwnedDomainSeams(), store }) }),
  });
}

/**
 * The ownership port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `RESYNC_OWNED_STORE_UNAVAILABLE`
 */
export function unavailableResyncOwnedPort(): ResyncOwnedPort {
  return resyncOwnedPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(resyncOwnedDomainSeams()) }),
  });
}
