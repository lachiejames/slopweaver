/**
 * Whether a test instance's transcript writes have landed, read from the call store after the hang-up: the instance is
 * held open until they have (`hangUpAndClose` in `./e2eCallInstance.ts`), because closing it first loses whatever the
 * page still had queued — the owner's last row and the call's `closed` line among it.
 */
import { transcriptEnd } from "./e2eCallEvidenceRead.js";
import { transcriptIdsIn } from "./e2eCallPreflight.js";
import type { CallSession } from "./e2eCallSession.js";

/**
 * The hang-up's wait for one session: whether its transcript writes have landed.
 *
 * @param session the scenario's session, whose store, launch-time transcripts and tracked calls are read
 * @returns the test the hang-up polls
 */
export function flushedOf({ session }: { session: CallSession }): () => Promise<boolean> {
  return async () =>
    transcriptsFlushed({
      before: session.transcriptsBefore,
      home: session.spec.home,
      tracked: session.tracker.transcriptCallIds,
    });
}

/**
 * Whether every transcript the session tracked, or the store gained since it began, shows its end. A store or a call
 * that cannot be read is not waited on: cleanup's own read, after the close, names that failure.
 *
 * @param home the call store home
 * @param before the transcripts the store held before the instance launched
 * @param tracked the transcripts the instance's own requests named
 * @returns whether the page's writes have landed
 */
export function transcriptsFlushed({
  home,
  before,
  tracked,
}: {
  home: string;
  before: ReadonlySet<string>;
  tracked: readonly string[];
}): boolean {
  const now = transcriptIdsIn({ home });
  if (now.isErr()) {
    return true;
  }
  const written = now.value.filter((callId) => !before.has(callId));
  return [...new Set([...tracked, ...written])].every((callId) => {
    const end = transcriptEnd({ callId, home });
    return end.isErr() || end.value !== undefined;
  });
}
