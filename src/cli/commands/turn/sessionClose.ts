/**
 * Closing one turn-lane session — a dispatched worker or its reviewer — on the harness its own record names.
 *
 * The one close both cleanups share (`./answerCleanup.ts` after a posted answer, `./reviewReap.ts` when a reviewer
 * is released), so the guard is composed in exactly one place: the named harness, wrapped in
 * `guardedSessionHarness`, so a session whose run still holds an open pull request with nothing waking on its checks
 * is held exactly as every other close is. The stored id is resolved first, never the recorded handle, because a
 * cmux restart renumbers a ref and keeps the id.
 *
 * Every outcome but `closed` comes back as one line of text rather than a throw or a typed error: both callers are
 * best-effort after the ask already ended, and each reports that line and carries on.
 */
import type { FreshVisibleSessionRef } from "../../../live/turn/tier.js";
import { withNamedSessionHarness } from "../../../sessionHarness/harnessChoice.js";
import { guardedSessionHarness } from "../../../sessionHarness/openPullRequestGuard.js";
import type { HarnessCloseOutcome } from "../../../sessionHarness/sessionHarness.js";

/** Close one recorded session, answering why it did not close as text, or `undefined` when it closed. */
export type RecordedSessionCloser = (options: { session: FreshVisibleSessionRef }) => Promise<string | undefined>;

/**
 * What a close that did not fail still left standing, as the line a cleanup reports.
 *
 * @param outcome the harness's own close outcome
 * @returns `undefined` for a closed session, otherwise the hold and whatever detail the harness gave with it
 */
export function closeOutcomeFailure({ outcome }: { outcome: HarnessCloseOutcome }): string | undefined {
  if (outcome.kind === "closed") {
    return undefined;
  }
  if (outcome.detail === undefined) {
    return `the close was held (${outcome.reason})`;
  }
  return `the close was held (${outcome.reason}): ${outcome.detail}`;
}

/**
 * The production closer: one connection to the recorded session's own harness for the one close, the guard composed
 * over it, released whatever the close answered.
 *
 * @param home the state home the open-pull-request guard reads its runs from
 * @returns the closer
 */
export function recordedSessionCloser({ home }: { home: string }): RecordedSessionCloser {
  return async ({ session }) =>
    withNamedSessionHarness({
      body: async ({ harness }) => {
        const guarded = guardedSessionHarness({ harness, home });
        const target = await guarded.resolve({ handle: session.sessionId });
        if (target.isErr()) {
          return target.error.message;
        }
        const closed = await guarded.close({ target: target.value });
        return closed.isErr() ? closed.error.message : closeOutcomeFailure({ outcome: closed.value });
      },
      name: session.harness,
    });
}
