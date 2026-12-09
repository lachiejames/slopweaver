/**
 * The Claude watch state over an in-memory store, for unit tests: the REAL port and register orchestration with the
 * real retired-file read and decoder, the database alone swapped (`./singletonRegisterFixture.ts`).
 */
import { type ClaudeWatchStatePort, claudeWatchStateDomainSeams } from "../claude/watchState.js";
import { claudeWatchStatePortOver } from "../claude/watchStateStore.js";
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
 * @param store the in-memory store, so a test can seed a row or read the rows back; omitted, a fresh one
 * @returns the port
 */
export function memoryClaudeWatchStatePort({
  store = memorySingletonStore(),
}: { store?: MemorySingletonStore } = {}): ClaudeWatchStatePort {
  return claudeWatchStatePortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...claudeWatchStateDomainSeams(), store }) }),
  });
}

/**
 * The port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `CLAUDE_WATCH_STATE_STORE_UNAVAILABLE`
 */
export function unavailableClaudeWatchStatePort(): ClaudeWatchStatePort {
  return claudeWatchStatePortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(claudeWatchStateDomainSeams()) }),
  });
}
