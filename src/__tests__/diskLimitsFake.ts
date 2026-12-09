/**
 * The owner's disk limits setting over an in-memory store, for unit tests: the REAL port and register orchestration
 * with the real retired-file import and decoder, the database alone swapped (`./singletonRegisterFixture.ts`).
 */
import type { DiskLimitSettingStoreError } from "../live/machine/diskLimitsErrors.js";
import {
  type DiskLimitDocument,
  type DiskLimitPort,
  diskLimitDomainSeams,
  diskLimitPortOver,
} from "../live/machine/diskLimitsStore.js";
import { type SingletonRegisterSeams, singletonRegister } from "../store/singletonRegister.js";
import {
  type MemorySingletonStore,
  memorySingletonRegisterSeams,
  memorySingletonStore,
  unavailableSingletonRegisterSeams,
} from "./singletonRegisterFixture.js";

/**
 * The port over an in-memory store.
 *
 * @param store the in-memory store, so a test can seed a row or read it back; omitted, a fresh empty one
 * @returns the port
 */
export function memoryDiskLimitPort({
  store = memorySingletonStore(),
}: { store?: MemorySingletonStore } = {}): DiskLimitPort {
  return diskLimitPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...diskLimitDomainSeams(), store }) }),
  });
}

/**
 * The port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `SETTING_STORE_UNAVAILABLE`
 */
export function unavailableDiskLimitPort(): DiskLimitPort {
  return diskLimitPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(diskLimitDomainSeams()) }),
  });
}

/**
 * The port over a store whose every compare-and-set loses to another writer: reads see the seeded row, and the write
 * that follows finds the revision moved — the race a CAS exists to catch.
 *
 * @param store the in-memory store, seeded with the row both writers read
 * @returns the port, and a count of the writes attempted so a test can prove a conflict is not retried
 */
export function racingDiskLimitPort({ store }: { store: MemorySingletonStore }): {
  readonly port: DiskLimitPort;
  readonly writes: () => number;
} {
  const base = memorySingletonRegisterSeams({ ...diskLimitDomainSeams(), store });
  let writes = 0;
  const seams: SingletonRegisterSeams<DiskLimitDocument, DiskLimitSettingStoreError> = {
    ...base,
    connect: async ({ home }) =>
      (await base.connect({ home })).map((rows) => ({
        ...rows,
        update: ({ document, expectedRevision }) => {
          writes += 1;
          // Another writer lands first, moving the revision under this one's pinned read.
          const current = store.rows.get(home);
          if (current !== undefined) {
            store.rows.set(home, { document: current.document, revision: current.revision + 1 });
          }
          return rows.update({ document, expectedRevision });
        },
      })),
  };
  return { port: diskLimitPortOver({ register: singletonRegister({ seams }) }), writes: () => writes };
}
