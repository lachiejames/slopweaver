/**
 * Releasing a reviewer, over a review record in the in-memory store and a temp home's session ledger, with a recording closer and
 * clock in place of the harness and the wall clock: the closer is handed exactly the reviewer's recorded session
 * BEFORE the clock is read; a close the harness refused is returned unchanged while the record is still stamped
 * and the ledger row still retired; with nothing to close the closer is never called and both writes still
 * happen; and the ledger's `closed` event names only this round's session, so an earlier round's row under the
 * same session key stays open.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type ReviewerReleaseNow, releaseReviewerWorkspace } from "../../../../../cli/commands/turn/reviewReap.js";
import type { RecordedSessionCloser } from "../../../../../cli/commands/turn/sessionClose.js";
import { unwrap } from "../../../../../lib/result.js";
import type { TurnRecordPorts } from "../../../../../live/turn/ports.js";
import type { ReviewRecord } from "../../../../../live/turn/review.js";
import { readReviewRecord, writeReview } from "../../../../../live/turn/reviewStore.js";
import { foldSessions, parseSessionLog, type SessionEvent } from "../../../../../sessions/session.js";
import { appendSessionEvent, readSessionLogText } from "../../../../../sessions/sessionStore.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";

const RELEASED_AT = "2026-10-01T12:00:00.000Z";
const SESSION_KEY = "review-C0SYNREVIEW1-1789000000.000100";

const RECORD: ReviewRecord = {
  answerDigest: "digest-1",
  answerPath: "/answers/answer.md",
  authorSession: "worker-session",
  carriedUnresolved: [],
  channel: "C0SYNREVIEW1",
  messageTs: "1789000000.000100",
  packetPath: "/reviews/packet.md",
  reviewer: {
    endpointHandle: "surface:2",
    endpointId: "surface-id-2",
    handle: "workspace:2",
    harness: "cmux",
    host: "claude-code",
    sessionId: "workspace-id-2",
  },
  reviewerSession: "reviewer-session",
  round: 2,
  schemaVersion: 3,
  spawnedAt: "2026-10-01T11:00:00.000Z",
  threadTs: "1789000000.000100",
  verdictPath: "/reviews/verdict.json",
};

let home: string;
let turnRecords: TurnRecordPorts;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "review-reap-"));
  turnRecords = inMemoryTurnStores({ now: () => new Date(RELEASED_AT) }).stores.turnRecords;
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** A closer answering one fixed result, tracing each call. */
function tracingCloser({ trace, answer }: { trace: string[]; answer: string | undefined }): RecordedSessionCloser {
  return async ({ session }) => {
    trace.push(`close ${session.harness} ${session.sessionId}`);
    return answer;
  };
}

/** The `closed` row this release writes for the reviewer's own session, at the release instant. */
const CLOSED_ROW = {
  kind: "closed",
  sessionId: "workspace-id-2",
  sessionKey: SESSION_KEY,
  tsIso: RELEASED_AT,
  workspaceRef: "workspace:2",
} as const;

/** A clock answering the fixed release instant, tracing each read. */
function tracingClock({ trace }: { trace: string[] }): ReviewerReleaseNow {
  return () => {
    trace.push("clock");
    return RELEASED_AT;
  };
}

/** The ledger's events as they now stand on disk. */
function ledgerEvents(): readonly SessionEvent[] {
  return parseSessionLog({ text: readSessionLogText({ home }) }).events;
}

describe("releaseReviewerWorkspace", () => {
  it("closes an app reviewer on the app, retiring only that app session's row", async () => {
    const trace: string[] = [];
    const appRecord: ReviewRecord = {
      ...RECORD,
      reviewer: {
        endpointHandle: "app:abc-1",
        endpointId: "abc-1",
        handle: "app:abc-1",
        harness: "app",
        host: "claude-code",
        sessionId: "abc-1",
      },
    };
    unwrap(await writeReview({ home, packet: "the packet", record: appRecord, turnRecords }));

    const failure = await releaseReviewerWorkspace({
      closeReviewer: tracingCloser({ answer: undefined, trace }),
      closeWorkspace: true,
      home,
      turnRecords,
      nowIso: tracingClock({ trace }),
      record: appRecord,
    });

    expect(failure).toBeUndefined();
    expect(trace).toEqual(["close app abc-1", "clock"]);
    expect(ledgerEvents()).toEqual([
      { kind: "closed", sessionId: "abc-1", sessionKey: SESSION_KEY, tsIso: RELEASED_AT, workspaceRef: "app:abc-1" },
    ]);
  });

  it("closes exactly the reviewer's workspace, then reads the clock, then stamps the record and retires the row", async () => {
    const trace: string[] = [];
    unwrap(await writeReview({ home, packet: "the packet", record: RECORD, turnRecords }));

    const failure = await releaseReviewerWorkspace({
      closeReviewer: tracingCloser({ answer: undefined, trace }),
      closeWorkspace: true,
      home,
      turnRecords,
      nowIso: tracingClock({ trace }),
      record: RECORD,
    });

    expect(failure).toBeUndefined();
    expect(trace).toEqual(["close cmux workspace-id-2", "clock"]);
    expect(unwrap(await readReviewRecord({ askIdentity: RECORD, home, turnRecords }))).toEqual({
      ...RECORD,
      releasedAt: RELEASED_AT,
    });
    expect(ledgerEvents()).toEqual([CLOSED_ROW]);
  });

  it("returns a close cmux refused unchanged, and still stamps the record and retires the row", async () => {
    const trace: string[] = [];
    unwrap(await writeReview({ home, packet: "the packet", record: RECORD, turnRecords }));

    const failure = await releaseReviewerWorkspace({
      closeReviewer: tracingCloser({ answer: "workspace not found", trace }),
      closeWorkspace: true,
      home,
      turnRecords,
      nowIso: tracingClock({ trace }),
      record: RECORD,
    });

    expect(failure).toBe("workspace not found");
    expect(trace).toEqual(["close cmux workspace-id-2", "clock"]);
    expect(unwrap(await readReviewRecord({ askIdentity: RECORD, home, turnRecords }))).toEqual({
      ...RECORD,
      releasedAt: RELEASED_AT,
    });
    expect(ledgerEvents()).toEqual([CLOSED_ROW]);
  });

  it("never calls the closer when there is no workspace to close, and still stamps and retires", async () => {
    const trace: string[] = [];
    unwrap(await writeReview({ home, packet: "the packet", record: RECORD, turnRecords }));

    const failure = await releaseReviewerWorkspace({
      closeReviewer: tracingCloser({ answer: "must not be reached", trace }),
      closeWorkspace: false,
      home,
      turnRecords,
      nowIso: tracingClock({ trace }),
      record: RECORD,
    });

    expect(failure).toBeUndefined();
    expect(trace).toEqual(["clock"]);
    expect(unwrap(await readReviewRecord({ askIdentity: RECORD, home, turnRecords }))).toEqual({
      ...RECORD,
      releasedAt: RELEASED_AT,
    });
    expect(ledgerEvents()).toEqual([CLOSED_ROW]);
  });

  it("retires only this round's workspace, leaving an earlier round's row under the same key open", async () => {
    const spawned = ({ workspaceRef, tsIso }: { workspaceRef: string; tsIso: string }): SessionEvent => ({
      branch: "main",
      cwd: "/checkout",
      kind: "spawned",
      sessionKey: SESSION_KEY,
      surfaceRef: "surface:1",
      tsIso,
      workspaceRef,
    });
    appendSessionEvent({ event: spawned({ tsIso: "2026-10-01T10:00:00.000Z", workspaceRef: "workspace:1" }), home });
    appendSessionEvent({ event: spawned({ tsIso: "2026-10-01T11:00:00.000Z", workspaceRef: "workspace:2" }), home });
    unwrap(await writeReview({ home, packet: "the packet", record: RECORD, turnRecords }));

    await releaseReviewerWorkspace({
      closeReviewer: tracingCloser({ answer: undefined, trace: [] }),
      closeWorkspace: true,
      home,
      turnRecords,
      nowIso: tracingClock({ trace: [] }),
      record: RECORD,
    });

    expect(foldSessions({ events: ledgerEvents() }).map((session) => [session.workspaceRef, session.status])).toEqual([
      ["workspace:2", "closed"],
      ["workspace:1", "open"],
    ]);
  });

  it("writes no record when the review was never opened, though the row is still retired", async () => {
    const failure = await releaseReviewerWorkspace({
      closeReviewer: tracingCloser({ answer: undefined, trace: [] }),
      closeWorkspace: false,
      home,
      turnRecords,
      nowIso: tracingClock({ trace: [] }),
      record: RECORD,
    });

    expect(failure).toBeUndefined();
    expect(unwrap(await readReviewRecord({ askIdentity: RECORD, home, turnRecords }))).toBeUndefined();
    expect(ledgerEvents()).toEqual([CLOSED_ROW]);
  });
});
