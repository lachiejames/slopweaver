/*
 * A failure that leaves stderr — a `session watch` diagnostic a recorded reading carries to the fleet page — is named
 * by its codes alone. Each error's message names the control socket's absolute path under the owner's home, which put
 * the owner's name on the page; each case feeds that path in and asserts both halves: the input carries it, the words
 * do not.
 */
import { describe, expect, it } from "vitest";
import { CmuxErrors, cmuxFailureWords } from "../../../cmux/errors.js";
import { hostInventoryFailureWords } from "../../../sessionHarness/cmuxHost.js";
import { harnessFailureWords, SessionHarnessErrors } from "../../../sessionHarness/errors.js";

const SOCKET_PATH = "/Users/acme-owner/.local/state/cmux/cmux.sock";
const REFUSAL = "Access denied - only processes started inside cmux can connect";
/** A message carrying what a harness's own words may hold, which the words must never take. */
const LEAKY = `acme_tool failed on ${SOCKET_PATH}`;

describe("cmuxFailureWords", () => {
  it("names an access refusal by code and reason, never the socket path its message carries", () => {
    const error = CmuxErrors.accessDenied({ refusal: REFUSAL, socketPath: SOCKET_PATH });
    expect(error.message).toContain(SOCKET_PATH);
    const words = cmuxFailureWords({ error });
    expect(words).toBe("SOCKET_UNAVAILABLE, access-denied");
    expect(words).not.toContain(SOCKET_PATH);
  });

  it("names a transport failure by its own reason", () => {
    const error = CmuxErrors.socketUnavailable({ detail: "connect ENOENT", socketPath: SOCKET_PATH });
    expect(error.message).toContain(SOCKET_PATH);
    expect(cmuxFailureWords({ error })).toBe("SOCKET_UNAVAILABLE, transport-unavailable");
  });

  it("names a refused call by its method and cmux's code, never cmux's prose", () => {
    const error = CmuxErrors.callFailed({ cmuxCode: "timeout", message: LEAKY, method: "workspace.list" });
    expect(cmuxFailureWords({ error })).toBe("CALL_FAILED on workspace.list, cmux code timeout");
  });

  it("says a cmux code that is free text is no identifier rather than printing it", () => {
    const error = CmuxErrors.callFailed({ cmuxCode: LEAKY, message: LEAKY, method: "workspace.list" });
    expect(cmuxFailureWords({ error })).toBe("CALL_FAILED on workspace.list, cmux code a code that is no identifier");
  });

  it("names any other failure by its code and method", () => {
    const error = CmuxErrors.malformedReply({ detail: LEAKY, method: "terminal.text" });
    expect(cmuxFailureWords({ error })).toBe("MALFORMED_REPLY on terminal.text");
  });
});

describe("harnessFailureWords", () => {
  it("names the code and an identifier cause, never the message", () => {
    const error = SessionHarnessErrors.unavailable({ causeCode: "ETIMEDOUT", message: LEAKY, operation: "picture" });
    expect(harnessFailureWords({ error })).toBe("HARNESS_UNAVAILABLE, cause ETIMEDOUT");
  });

  it("says a cause that is free text is no identifier rather than printing it", () => {
    const error = SessionHarnessErrors.operationFailed({ causeCode: LEAKY, message: LEAKY, operation: "picture" });
    expect(harnessFailureWords({ error })).toBe("HARNESS_OPERATION_FAILED, cause a code that is no identifier");
  });

  it("names only the code of an error that carries no cause", () => {
    const error = SessionHarnessErrors.sessionNotFound({ handle: "app:acme", message: LEAKY });
    expect(harnessFailureWords({ error })).toBe("SESSION_NOT_FOUND");
  });
});

describe("hostInventoryFailureWords", () => {
  it("names the harness's inventory failure — production's shape — by code and cause, never the socket path", () => {
    const error = SessionHarnessErrors.unavailable({
      causeCode: "SOCKET_UNAVAILABLE",
      message: `cmux control socket unavailable at ${SOCKET_PATH}: cmux refused the connection: ${REFUSAL}`,
      operation: "list",
    });
    expect(error.message).toContain(SOCKET_PATH);
    const words = hostInventoryFailureWords({ error });
    expect(words).toBe("HARNESS_UNAVAILABLE, cause SOCKET_UNAVAILABLE");
    expect(words).not.toContain(SOCKET_PATH);
  });

  it("names a cmux client's inventory failure by cmux's code and reason", () => {
    const error = CmuxErrors.accessDenied({ refusal: REFUSAL, socketPath: SOCKET_PATH });
    expect(hostInventoryFailureWords({ error })).toBe("SOCKET_UNAVAILABLE, access-denied");
  });
});
