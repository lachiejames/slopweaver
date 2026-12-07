/**
 * When a cmux socket failure proves no cmux is serving (`not-running`), and how an inventory failure is recognised as
 * that proof without ever becoming an empty list. The proof is positive absence, so every arm that is NOT it — a connection that had opened, a path or
 * permission fault, another candidate socket on disk, an access refusal — is asserted to stay a failure.
 */
import { describe, expect, it } from "vitest";

import {
  CmuxErrors,
  cmuxConnectFailureReason,
  isCmuxNotRunning,
  keystrokeMayHaveLanded,
} from "../../../cmux/errors.js";
import { endingOf } from "../../../cmux/eventStreamEnding.js";
import { inventoryProvesCmuxNotRunning } from "../../../sessionHarness/cmuxNotRunning.js";
import { harnessErrorFromCmux } from "../../../sessionHarness/cmuxSession.js";

/** A Node system error carrying `code`, the shape `net.connect` emits. */
function systemError({ code }: { code: string }): Error {
  return Object.assign(new Error(`connect ${code} /tmp/cmux.sock`), { code });
}

const NOT_RUNNING = CmuxErrors.connectFailed({
  cause: systemError({ code: "ENOENT" }),
  connected: false,
  otherCandidateExists: false,
  socketPath: "/tmp/cmux.sock",
});

describe("cmuxConnectFailureReason", () => {
  it.each(["ENOENT", "ECONNREFUSED"])(
    "reads %s before the connection opened, with no other candidate, as not-running",
    (code) => {
      expect(
        cmuxConnectFailureReason({ cause: systemError({ code }), connected: false, otherCandidateExists: false }),
      ).toBe("not-running");
    },
  );

  it.each(["EACCES", "ENOTSOCK", "EINVAL", "ENOTDIR", "ECONNRESET", "EPIPE", "ETIMEDOUT"])(
    "reads %s as transport-unavailable — a path, permission or mid-stream fault says nothing about cmux running",
    (code) => {
      expect(
        cmuxConnectFailureReason({ cause: systemError({ code }), connected: false, otherCandidateExists: false }),
      ).toBe("transport-unavailable");
    },
  );

  it("reads a refused connect as transport-unavailable once the connection had opened", () => {
    expect(
      cmuxConnectFailureReason({
        cause: systemError({ code: "ECONNREFUSED" }),
        connected: true,
        otherCandidateExists: false,
      }),
    ).toBe("transport-unavailable");
  });

  it("reads a refused connect as transport-unavailable while another candidate socket exists a live cmux may serve", () => {
    expect(
      cmuxConnectFailureReason({
        cause: systemError({ code: "ENOENT" }),
        connected: false,
        otherCandidateExists: true,
      }),
    ).toBe("transport-unavailable");
  });

  it("reads an error with no code as transport-unavailable", () => {
    expect(
      cmuxConnectFailureReason({ cause: new Error("closed"), connected: false, otherCandidateExists: false }),
    ).toBe("transport-unavailable");
  });
});

describe("isCmuxNotRunning and keystrokeMayHaveLanded", () => {
  it("names only the not-running reason, and says a keystroke sent to it never landed", () => {
    const transport = CmuxErrors.socketUnavailable({ detail: "write EPIPE", socketPath: "/tmp/cmux.sock" });
    const denied = CmuxErrors.accessDenied({ refusal: "Access denied", socketPath: "/tmp/cmux.sock" });

    expect(NOT_RUNNING.reason).toBe("not-running");
    expect(isCmuxNotRunning({ error: NOT_RUNNING })).toBe(true);
    expect(isCmuxNotRunning({ error: transport })).toBe(false);
    expect(isCmuxNotRunning({ error: denied })).toBe(false);
    expect(keystrokeMayHaveLanded({ error: NOT_RUNNING })).toBe(false);
    expect(keystrokeMayHaveLanded({ error: transport })).toBe(true);
  });

  it("keeps the socket path and the kernel's words in the message", () => {
    expect(NOT_RUNNING.message).toBe(
      "cmux control socket unavailable at /tmp/cmux.sock: connect ENOENT /tmp/cmux.sock",
    );
  });
});

describe("endingOf — an event stream that stopped", () => {
  it("types a stream whose connect nobody listened to as not-running", () => {
    const ending = endingOf({
      buffer: "",
      capability: undefined,
      cause: systemError({ code: "ENOENT" }),
      connected: false,
      otherCandidateExists: false,
      socketPath: "/tmp/cmux.sock",
    });

    expect(isCmuxNotRunning({ error: ending! })).toBe(true);
  });

  it("types a stream that had connected and then failed as transport-unavailable, whatever the code", () => {
    const ending = endingOf({
      buffer: "",
      capability: undefined,
      cause: systemError({ code: "ECONNREFUSED" }),
      connected: true,
      otherCandidateExists: false,
      socketPath: "/tmp/cmux.sock",
    });

    expect(ending).toEqual({
      cause: systemError({ code: "ECONNREFUSED" }),
      code: "SOCKET_UNAVAILABLE",
      message: "cmux control socket unavailable at /tmp/cmux.sock: connect ECONNREFUSED /tmp/cmux.sock",
      reason: "transport-unavailable",
      socketPath: "/tmp/cmux.sock",
    });
  });
});

describe("inventoryProvesCmuxNotRunning", () => {
  it("is true for cmux's not-running failure and for the harness's flagged one", () => {
    expect(inventoryProvesCmuxNotRunning({ error: NOT_RUNNING })).toBe(true);
    expect(
      inventoryProvesCmuxNotRunning({
        error: harnessErrorFromCmux({ error: NOT_RUNNING, operation: "list" }),
      }),
    ).toBe(true);
  });

  it("is false for every other failure, so an unreachable or refusing cmux is never read as absent", () => {
    const transport = CmuxErrors.socketUnavailable({ detail: "write EPIPE", socketPath: "/tmp/cmux.sock" });
    const denied = CmuxErrors.accessDenied({ refusal: "Access denied", socketPath: "/tmp/cmux.sock" });
    const timedOut = CmuxErrors.timedOut({ method: "workspace.list", timeoutMs: 15_000 });

    expect(inventoryProvesCmuxNotRunning({ error: transport })).toBe(false);
    expect(inventoryProvesCmuxNotRunning({ error: denied })).toBe(false);
    expect(inventoryProvesCmuxNotRunning({ error: timedOut })).toBe(false);
    expect(
      inventoryProvesCmuxNotRunning({ error: harnessErrorFromCmux({ error: transport, operation: "list" }) }),
    ).toBe(false);
  });
});
