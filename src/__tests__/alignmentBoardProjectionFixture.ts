/**
 * The Alignment board projection over an in-memory store, for unit tests: the REAL port and register orchestration
 * with the real retired-file read and decoder, the database alone swapped (`./singletonRegisterFixture.ts`).
 */
import {
  type AlignmentBoardProjectionPort,
  alignmentBoardProjectionDomainSeams,
  alignmentBoardProjectionPortOver,
} from "../handover/alignmentBoardProjectionStore.js";
import { singletonRegister } from "../store/singletonRegister.js";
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
export function memoryAlignmentBoardProjectionPort({
  store = memorySingletonStore(),
}: {
  store?: MemorySingletonStore;
} = {}): AlignmentBoardProjectionPort {
  return alignmentBoardProjectionPortOver({
    register: singletonRegister({
      seams: memorySingletonRegisterSeams({ ...alignmentBoardProjectionDomainSeams(), store }),
    }),
  });
}

/**
 * The port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `ALIGNMENT_BOARD_STORE_UNAVAILABLE`
 */
export function unavailableAlignmentBoardProjectionPort(): AlignmentBoardProjectionPort {
  return alignmentBoardProjectionPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(alignmentBoardProjectionDomainSeams()) }),
  });
}
