/**
 * A dispatch record's locator names the harness that opened its worker: an app session's parses as itself, a V3
 * record — cmux's own field names, no harness — reads as the cmux arm field for field, and a V3 record carrying the
 * V4 locator is refused, because a version names its own shape. Pure: literal records in, parses out.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { type FreshDispatchRecord, parseFreshDispatchRecord } from "../../../../live/turn/dispatch.js";

const RECORD: FreshDispatchRecord = {
  askPermalink: "https://example.slack.com/archives/C1/p1785000000000100",
  briefPath: "/tmp/brief.json",
  channel: "C1",
  decision: {
    confidence: "high",
    needs: [],
    rationale: "a live investigation is needed",
    response: "respond",
    schemaVersion: 1,
    tier: "fresh-visible-session",
    truthMode: "none",
  },
  dispatchId: "dispatch-1",
  execution: { mode: "continuous-drain", supervisorHost: "claude-code" },
  leaseExpiresAt: "2026-08-12T02:00:00.000Z",
  messageTs: "1785000000.000100",
  schemaVersion: 4,
  session: {
    endpointHandle: "surface:1",
    endpointId: "id-surface:1",
    handle: "workspace:1",
    harness: "cmux",
    host: "claude-code",
    sessionId: "id-workspace:1",
  },
  threadTs: "1785000000.000100",
};

describe("parseFreshDispatchRecord, by the harness its locator names", () => {
  it("accepts an app session's locator, its harness named", () => {
    const appRecord: FreshDispatchRecord = {
      ...RECORD,
      session: {
        endpointHandle: "app:abc-1",
        endpointId: "abc-1",
        handle: "app:abc-1",
        harness: "app",
        host: "claude-code",
        sessionId: "abc-1",
      },
    };
    expect(unwrap(parseFreshDispatchRecord({ value: appRecord }))).toEqual(appRecord);
  });

  it("reads a V3 record, written with no harness, as the cmux arm, field for field", () => {
    const cmuxWorkspaceRecord = {
      ...RECORD,
      schemaVersion: 3,
      session: {
        host: "claude-code",
        sessionName: "acme-worker",
        surfaceId: "id-surface:1",
        surfaceRef: "surface:1",
        workspaceId: "id-workspace:1",
        workspaceRef: "workspace:1",
      },
    };
    expect(unwrap(parseFreshDispatchRecord({ value: cmuxWorkspaceRecord }))).toEqual({
      ...RECORD,
      session: { ...RECORD.session, sessionName: "acme-worker" },
    });
  });

  it("refuses a V3 record that already carries the V4 locator — a version names its own shape", () => {
    const result = parseFreshDispatchRecord({ value: { ...RECORD, schemaVersion: 3 } });
    expect(unwrapErr(result)).toEqual([
      "Invalid input: expected string, received undefined",
      "Invalid input: expected string, received undefined",
      "Invalid input: expected string, received undefined",
      "Invalid input: expected string, received undefined",
      'Unrecognized keys: "endpointHandle", "endpointId", "handle", "harness", "sessionId"',
    ]);
  });
});
