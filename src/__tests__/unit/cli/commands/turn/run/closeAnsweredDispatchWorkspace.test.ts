/*
 * `closeAnsweredDispatchWorkspace`: after an answered completion it closes exactly the dispatched session, on the
 * harness its record names, it leaves a direct, withheld or failed one alone, and it reports a close failure the
 * seam returned.
 */
import { describe, expect, it } from "vitest";

import { closeAnsweredDispatchWorkspace } from "../../../../../../cli/commands/turn/answerCleanup.js";
import type { RecordedSessionCloser } from "../../../../../../cli/commands/turn/sessionClose.js";
import { askIdentityOf } from "../../../../../../live/ask/identity.js";
import type { TurnCompletion } from "../../../../../../live/turn/envelope.js";
import type { FreshVisibleSessionRef } from "../../../../../../live/turn/tier.js";
import { BRIEF } from "./harness.js";

const ANSWERED_COMPLETION: TurnCompletion = {
  askIdentity: askIdentityOf({ source: BRIEF }),
  primary: { answerTs: "1.3", kind: "answered" },
  provenance: { modelId: "test-model" },
  secondaryFailures: [],
  turnId: "turn-1",
  workingTs: "1.2",
};

/** A cmux worker with the given workspace id. */
function cmuxWorker({ sessionId }: { sessionId: string }): FreshVisibleSessionRef {
  return {
    endpointHandle: "surface:42",
    endpointId: "id-surface-42",
    handle: "workspace:42",
    harness: "cmux",
    host: "claude-code",
    sessionId,
  };
}

/** The same worker opened in the desktop app. */
const APP_WORKER: FreshVisibleSessionRef = {
  endpointHandle: "app:abc-1",
  endpointId: "abc-1",
  handle: "app:abc-1",
  harness: "app",
  host: "claude-code",
  sessionId: "abc-1",
};

/** A closer recording `<harness> <id>` for every session it is asked to close, and closing each. */
function recordingCloser({ closed }: { closed: string[] }): RecordedSessionCloser {
  return ({ session }) => {
    closed.push(`${session.harness} ${session.sessionId}`);
    return Promise.resolve(undefined);
  };
}

describe("closeAnsweredDispatchWorkspace", () => {
  it("closes exactly the dispatched workspace, by id, after an answered completion", async () => {
    const closed: string[] = [];

    const failure = await closeAnsweredDispatchWorkspace({
      close: recordingCloser({ closed }),
      completion: ANSWERED_COMPLETION,
      session: cmuxWorker({ sessionId: "id-workspace-42" }),
    });

    expect(failure).toBe(undefined);
    expect(closed).toEqual(["cmux id-workspace-42"]);
  });

  it("closes an app worker on the app, by its session id", async () => {
    const closed: string[] = [];

    const failure = await closeAnsweredDispatchWorkspace({
      close: recordingCloser({ closed }),
      completion: ANSWERED_COMPLETION,
      session: APP_WORKER,
    });

    expect(failure).toBe(undefined);
    expect(closed).toEqual(["app abc-1"]);
  });

  it("leaves direct, withheld and failed workspaces alone", async () => {
    const closed: string[] = [];
    const close = recordingCloser({ closed });

    const direct = await closeAnsweredDispatchWorkspace({
      close,
      completion: ANSWERED_COMPLETION,
      session: undefined,
    });
    const withheld = await closeAnsweredDispatchWorkspace({
      close,
      completion: {
        ...ANSWERED_COMPLETION,
        primary: {
          held: { code: "held", id: "queue-1", reason: "review" },
          kind: "withheld",
          noticeTs: "1.3",
        },
      },
      session: cmuxWorker({ sessionId: "id-workspace-withheld" }),
    });
    const failed = await closeAnsweredDispatchWorkspace({
      close,
      completion: {
        ...ANSWERED_COMPLETION,
        primary: { kind: "failed", noticeTs: "1.3", reason: "failed" },
      },
      session: cmuxWorker({ sessionId: "id-workspace-failed" }),
    });

    expect([direct, withheld, failed]).toEqual([undefined, undefined, undefined]);
    expect(closed).toEqual([]);
  });

  it("reports the close failure the seam returned", async () => {
    const failure = await closeAnsweredDispatchWorkspace({
      close: () => Promise.resolve("cmux close failed"),
      completion: ANSWERED_COMPLETION,
      session: cmuxWorker({ sessionId: "id-workspace-42" }),
    });

    expect(failure).toBe("cmux close failed");
  });
});
