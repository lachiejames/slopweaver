/**
 * The watch's state over the store — the half of `./watchState.ts` that imports the database, kept apart so only a
 * first read or write loads it (that module's header says why).
 */
import { err, ok } from "#lib/result.js";

import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  singletonRegister,
} from "../store/singletonRegister.js";

import {
  type ClaudeWatchStateDocument,
  type ClaudeWatchStateError,
  type ClaudeWatchStatePort,
  type ClaudeWatchStateSnapshot,
  claudeWatchStateDomainSeams,
  EMPTY_CLAUDE_WATCH_STATE,
} from "./watchState.js";

/**
 * A register snapshot as the watch reads it: no row means the empty state at revision `null`.
 *
 * @param document the decoded document, undefined when no row backs it
 * @param revision the revision a writer pins to
 * @returns the snapshot
 */
function snapshotOf({
  document,
  revision,
}: {
  document: ClaudeWatchStateDocument | undefined;
  revision: number | null;
}): ClaudeWatchStateSnapshot {
  if (document === undefined) {
    return { document: EMPTY_CLAUDE_WATCH_STATE, revision };
  }
  return { document, revision };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * A compare-and-set conflict is handed back as it is, never re-read and retried: unlike the plan probes, nothing here
 * merges. Re-judging a tick against another watch's newer record is that watch's job, not this one's.
 *
 * @param register the register's read, peek and compare-and-set
 * @returns the port
 */
export function claudeWatchStatePortOver({
  register,
}: {
  register: SingletonRegisterOperations<ClaudeWatchStateDocument, ClaudeWatchStateError>;
}): ClaudeWatchStatePort {
  return {
    compareAndSet: async ({ document, expectedRevision, home }) => {
      const set = await register.compareAndSet({ document, expectedRevision, home });
      if (set.isErr()) {
        return err(set.error);
      }
      return ok({ document: set.value.document, revision: set.value.revision });
    },
    peek: async ({ home }) => (await register.peek({ home })).map((snapshot) => snapshotOf(snapshot)),
    read: async ({ home }) => (await register.read({ home })).map((snapshot) => snapshotOf(snapshot)),
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `./watchState.ts`'s lazy port hands every call to
 */
export function productionClaudeWatchStatePort(): ClaudeWatchStatePort {
  return claudeWatchStatePortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...claudeWatchStateDomainSeams(), id: "claude-watch-state" }),
    }),
  });
}
