/**
 * The one mapper from a session-harness failure to a recorded delivery: a refusal the harness typed and a request
 * that never left both typed nothing, and a message whose answer was lost is `unconfirmed`, as cmux's is. Every
 * stored refusal class still decodes.
 */
import { describe, expect, it } from "vitest";

import { type SessionHarnessError, SessionHarnessErrors } from "../../../sessionHarness/errors.js";
import { DELIVERY_REFUSALS, type Delivery, deliveryOfHarnessError } from "../../../talk/deliveryOutcome.js";

const AT = "2026-12-02T01:00:00.000Z";
const CHAIR = "app:a0000107-0000-4000-8000-0000000000a1";

/** The delivery one failure maps to, from the courier. */
const mapped = ({ error }: { error: SessionHarnessError }): Delivery =>
  deliveryOfHarnessError({ atIso: AT, error, targetLabel: CHAIR, via: "courier" });

describe("deliveryOfHarnessError", () => {
  it("records a held arrow as skipped, nothing typed", () => {
    const error = SessionHarnessErrors.messageArrowHeld({ detail: "held a message from a process in no session" });
    expect(mapped({ error })).toEqual({
      atIso: AT,
      detail: "not typed: held a message from a process in no session",
      kind: "skipped",
      refusal: "message-arrow-held",
      via: "courier",
    });
  });

  it("records a chair the app no longer hosts as skipped, naming its handle", () => {
    const error = SessionHarnessErrors.sessionNotFound({ handle: CHAIR, message: "no such session" });
    expect(mapped({ error })).toEqual({
      atIso: AT,
      detail: `not typed: the chair ${CHAIR} is not reachable: no such session`,
      kind: "skipped",
      refusal: "session-not-found",
      via: "courier",
    });
  });

  it("records a delivery the harness cannot honour as failed", () => {
    const error = SessionHarnessErrors.deliveryUnsupported({
      delivery: "later",
      implementation: "app",
      why: "old app",
    });
    expect(mapped({ error })).toEqual({
      atIso: AT,
      detail: 'the app session harness cannot honour delivery "later": old app; nothing was sent',
      kind: "failed",
      refusal: "delivery-unsupported",
      via: "courier",
    });
  });

  it.each(["ENOENT", "ECONNREFUSED", "NO_UID", "PROTOCOL_MISMATCH"])(
    "records a message whose request never left (%s) as failed, unreachable",
    (causeCode) => {
      const error = SessionHarnessErrors.unavailable({ causeCode, message: "not serving", operation: "message" });
      expect(mapped({ error })).toEqual({
        atIso: AT,
        detail: "the session harness could not be reached: not serving",
        kind: "failed",
        refusal: "harness-unreachable",
        via: "courier",
      });
    },
  );

  it.each(["TIMEOUT", "ECONNRESET", "EPIPE", "SOCKET_ERROR"])(
    "records a message whose answer was lost in transport (%s) as unconfirmed",
    (causeCode) => {
      const error = SessionHarnessErrors.unavailable({ causeCode, message: "no answer", operation: "message" });
      expect(mapped({ error })).toEqual({
        atIso: AT,
        detail: `the session harness lost the line mid-send, so it may or may not be in the supervisor's chat (${CHAIR}): no answer`,
        kind: "unconfirmed",
        via: "courier",
      });
    },
  );

  it("records a resolve that timed out as failed — no line was sent yet", () => {
    const error = SessionHarnessErrors.unavailable({
      causeCode: "TIMEOUT",
      message: "no answer",
      operation: "resolve",
    });
    expect(mapped({ error })).toEqual({
      atIso: AT,
      detail: "the session harness could not be reached: no answer",
      kind: "failed",
      refusal: "harness-unreachable",
      via: "courier",
    });
  });

  it("records a harness that refused this process as access denied", () => {
    const error = SessionHarnessErrors.unavailable({
      accessDenied: true,
      causeCode: "SOCKET_UNAVAILABLE",
      message: "only processes started inside cmux can connect",
      operation: "message",
    });
    expect(mapped({ error })).toEqual({
      atIso: AT,
      detail: "the session harness refused this process: only processes started inside cmux can connect",
      kind: "failed",
      refusal: "cmux-access-denied",
      via: "courier",
    });
  });

  it.each(["MALFORMED", "UNEXPECTED_ANSWER"])(
    "records a message answered in a shape that could not be read (%s) as unconfirmed",
    (causeCode) => {
      const error = SessionHarnessErrors.operationFailed({ causeCode, message: "hung up", operation: "message" });
      expect(mapped({ error }).kind).toBe("unconfirmed");
    },
  );

  it("records a message the app refused in its own answer as failed", () => {
    const error = SessionHarnessErrors.operationFailed({
      causeCode: "BAD_REQUEST",
      message: "too long",
      operation: "message",
    });
    expect(mapped({ error })).toEqual({
      atIso: AT,
      detail: "the session harness refused the line: too long",
      kind: "failed",
      refusal: "harness-send-failed",
      via: "courier",
    });
  });

  it("records a resolve answered unreadably as failed — no line was sent yet", () => {
    const error = SessionHarnessErrors.operationFailed({
      causeCode: "MALFORMED",
      message: "hung up",
      operation: "resolve",
    });
    expect(mapped({ error }).kind).toBe("failed");
  });

  it("records a held stop press as failed, never typed", () => {
    const error = SessionHarnessErrors.stopPressHeld({ detail: "its pull request is open" });
    expect(mapped({ error })).toEqual({
      atIso: AT,
      detail: "the session harness refused the line: its pull request is open",
      kind: "failed",
      refusal: "harness-send-failed",
      via: "courier",
    });
  });
});

describe("DELIVERY_REFUSALS", () => {
  it("keeps every class a stored turn already names, then the harness classes, then the pin-record classes", () => {
    expect(DELIVERY_REFUSALS).toEqual([
      "cmux-access-denied",
      "cmux-unreachable",
      "no-pinned-supervisor",
      "multiple-pinned-supervisors",
      "composer-busy",
      "composer-unreadable",
      "cmux-send-failed",
      "courier-unavailable",
      "harness-unreachable",
      "session-not-found",
      "delivery-unsupported",
      "message-arrow-held",
      "harness-send-failed",
      "unclassified",
      "supervisor-record-unreadable",
      "supervisor-not-located",
      "supervisor-session-unconfirmed",
    ]);
  });
});
