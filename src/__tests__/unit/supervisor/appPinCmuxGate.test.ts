/**
 * The app pin's cmux gate, which `cmux pin` on an app session and a Recovery press both apply: only a read that
 * answered lets an app session go on to the pin, a `cmuxOnly` refusal and a closed cmux both stop it, and the words a
 * press shows say which.
 */
import { describe, expect, it } from "vitest";
import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";
import { SessionHarnessErrors } from "../../../sessionHarness/errors.js";
import { AppPinErrors } from "../../../supervisor/appPin.js";
import {
  APP_CHAIR_CMUX_REFUSED_REASON,
  appChairPinBlock,
  appPinCmuxGate,
  appPinCmuxListedOf,
  appPinCmuxReadOf,
} from "../../../supervisor/appPinCmuxGate.js";

const DENIED =
  "cmux control socket unavailable at /s.sock: cmux refused the connection: Access denied - only processes started inside cmux can connect";

const CLOSED = "cmux control socket unavailable at /s.sock: connect ENOENT /s.sock";

const ABSENT = { kind: "absent" } as const;

const RECORDED = {
  kind: "pin",
  record: {
    pinnedAtIso: "2026-11-09T01:00:00.000Z",
    session: { host: "claude-code", id: "a0000013-0000-4000-8000-000000000014" },
    workspaceId: "8e2f1c4a-0000-4000-8000-000000000007",
    workspaceRef: "workspace:7",
  },
} as const;

describe("appPinCmuxListedOf", () => {
  it("keeps only the pinned workspaces' refs", () => {
    const listed = ok([
      { pinned: true, workspaceRef: "workspace:7" },
      { pinned: false, workspaceRef: "workspace:8" },
    ]);
    expect(unwrap(appPinCmuxListedOf({ listed }))).toEqual(["workspace:7"]);
  });

  it("carries a cmuxOnly refusal as accessDenied", () => {
    const listed = err(
      SessionHarnessErrors.unavailable({
        accessDenied: true,
        causeCode: "SOCKET_UNAVAILABLE",
        message: DENIED,
        operation: "list",
      }),
    );
    expect(unwrapErr(appPinCmuxListedOf({ listed }))).toEqual({ accessDenied: true, message: DENIED });
  });

  it("carries a closed cmux as a plain failure, since its connect error cannot say not running", () => {
    const listed = err(
      SessionHarnessErrors.unavailable({ causeCode: "SOCKET_UNAVAILABLE", message: CLOSED, operation: "list" }),
    );
    expect(unwrapErr(appPinCmuxListedOf({ listed }))).toEqual({ message: CLOSED });
  });
});

describe("appPinCmuxGate", () => {
  it("lets the pin go on past a read that answered, with the refs its collision rule checks", () => {
    const read = appPinCmuxReadOf({ result: ok(["workspace:7"]) });
    const gate = appPinCmuxGate({ disposition: { kind: "absent" }, read });
    expect(gate).toEqual({ kind: "may-pin", pinnedWorkspaceRefs: ["workspace:7"] });
  });

  it("opens a press's chair past a read that answered with nothing pinned", () => {
    const gate = appPinCmuxGate({ disposition: ABSENT, read: appPinCmuxReadOf({ result: ok([]) }) });
    expect(appChairPinBlock({ disposition: ABSENT, gate })).toBeUndefined();
  });

  it("opens no press chair beside a cmux pin when no record exists, in the bare pin's own words", () => {
    const gate = appPinCmuxGate({ disposition: ABSENT, read: appPinCmuxReadOf({ result: ok(["workspace:7"]) }) });
    expect(appChairPinBlock({ disposition: ABSENT, gate })).toBe(
      AppPinErrors.cmuxHeld({ workspaceRefs: ["workspace:7"] }).message,
    );
    expect(appChairPinBlock({ disposition: ABSENT, gate })).toBe(
      "cmux already has workspace:7 pinned as the supervisor, so this app session would be a second one — take over with `slopweaver cmux takeover` instead",
    );
  });

  it("leaves a cmux pin beside a present record to the takeover the chair runs", () => {
    const gate = appPinCmuxGate({ disposition: RECORDED, read: appPinCmuxReadOf({ result: ok(["workspace:7"]) }) });
    expect(appChairPinBlock({ disposition: RECORDED, gate })).toBeUndefined();
  });

  it("stops the pin when cmux refuses app sessions, naming cmuxOnly", () => {
    const read = appPinCmuxReadOf({ result: err({ accessDenied: true, message: DENIED }) });
    const gate = appPinCmuxGate({ disposition: { kind: "absent" }, read });
    expect(gate).toEqual({ kind: "cannot-pin", read: { kind: "access-denied", why: DENIED } });
    expect(appChairPinBlock({ disposition: ABSENT, gate })).toBe(APP_CHAIR_CMUX_REFUSED_REASON);
    expect(APP_CHAIR_CMUX_REFUSED_REASON).toBe(
      "cmux refuses app sessions while it runs (cmuxOnly), so an app chair could never take the pin",
    );
  });

  it("stops the pin when cmux is not running, quoting why it could not be read", () => {
    const read = appPinCmuxReadOf({ result: err({ message: CLOSED }) });
    const gate = appPinCmuxGate({ disposition: { kind: "absent" }, read });
    expect(gate).toEqual({ kind: "cannot-pin", read: { kind: "unreadable", why: CLOSED } });
    expect(appChairPinBlock({ disposition: ABSENT, gate })).toBe(
      `cmux could not be read (${CLOSED}), so an app chair could never take the pin`,
    );
  });
});
