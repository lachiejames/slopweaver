/**
 * `slopweaver desktop open`'s pure decisions: the arguments it takes, which processes are the owner's installed app,
 * what one ping answer means for the wait, and the line each outcome reads as.
 */
import { describe, expect, it } from "vitest";

import { err, ok, type Result } from "#lib/result.js";
import { INSTALLED_BUNDLE } from "../../../desktop/installPlan.js";
import {
  attributeServing,
  desktopOpenArgs,
  installedOwnerAppPids,
  pingVerdict,
  renderDesktopOpenOutcome,
} from "../../../desktop/openPlan.js";
import type { AppHarnessResponse } from "../../../sessionHarness/appProtocol.js";
import type { AppTransportFailure } from "../../../sessionHarness/appSocketTransport.js";

const EXECUTABLE = `${INSTALLED_BUNDLE}/Contents/MacOS/Slopweaver`;

/** One ping answer, as the transport returns it. */
type Answer = Result<AppHarnessResponse, AppTransportFailure>;

/** An answer the control plane sent back. */
function answered({ response }: { response: AppHarnessResponse }): Answer {
  return ok(response);
}

/** A failure to reach or read the app. */
function failed({ failure }: { failure: AppTransportFailure }): Answer {
  return err(failure);
}

describe("desktopOpenArgs", () => {
  it("takes no arguments", () => {
    expect(desktopOpenArgs({ args: [] })).toEqual({ help: false });
  });

  it("takes --help or -h alone", () => {
    expect([desktopOpenArgs({ args: ["--help"] }), desktopOpenArgs({ args: ["-h"] })]).toEqual([
      { help: true },
      { help: true },
    ]);
  });

  it("refuses any other argument, help beside another included", () => {
    expect([
      desktopOpenArgs({ args: ["--home", "/h"] }),
      desktopOpenArgs({ args: ["--help", "--home"] }),
      desktopOpenArgs({ args: ["now"] }),
    ]).toEqual([undefined, undefined, undefined]);
  });
});

describe("installedOwnerAppPids", () => {
  it("finds the installed app's main process", () => {
    expect(installedOwnerAppPids({ ps: `  101 ${EXECUTABLE}\n  102 ${EXECUTABLE} --checkout=/main` })).toEqual([
      101, 102,
    ]);
  });

  it("does not count a desktop e2e test instance of the same bundle", () => {
    const ps = [
      `  201 ${EXECUTABLE} --slopweaver-desktop-e2e=/tmp/walk --checkout=/main`,
      `  202 ${EXECUTABLE} --slopweaver-desktop-e2e`,
    ].join("\n");
    expect(installedOwnerAppPids({ ps })).toEqual([]);
  });

  it("does not count a build folder's copy, a helper, or a process naming the bundle as an argument", () => {
    const ps = [
      "  301 /w/desktop/dist/mac-arm64/Slopweaver.app/Contents/MacOS/Slopweaver",
      `  302 ${INSTALLED_BUNDLE}/Contents/Frameworks/Slopweaver Helper.app/Contents/MacOS/Slopweaver Helper`,
      `  303 /usr/bin/open -g ${INSTALLED_BUNDLE}`,
      `  304 /bin/zsh -c ${EXECUTABLE}`,
    ].join("\n");
    expect(installedOwnerAppPids({ ps })).toEqual([]);
  });

  it("keeps the owner's copy when a test instance runs beside it", () => {
    const ps = [`  401 ${EXECUTABLE} --slopweaver-desktop-e2e=/tmp/walk`, `  402 ${EXECUTABLE}`].join("\n");
    expect(installedOwnerAppPids({ ps })).toEqual([402]);
  });

  it("finds nothing in an empty process list", () => {
    expect(installedOwnerAppPids({ ps: "" })).toEqual([]);
  });
});

describe("pingVerdict", () => {
  it("reads pong as serving, carrying the pid that answered", () => {
    const answer = answered({ response: { appPid: 9, kind: "pong", startedAtIso: "2026-12-02T09:00:00.000Z" } });
    expect(pingVerdict({ answer })).toEqual({ appPid: 9, kind: "serving" });
  });

  it("stops on any other answer, naming its kind", () => {
    const answer = answered({ response: { kind: "aborted" } });
    expect(pingVerdict({ answer })).toEqual({
      kind: "stop",
      message: "the desktop app answered ping with aborted, not pong",
    });
  });

  it("asks again while the socket is missing, refusing or slow", () => {
    expect(
      ["ENOENT", "ECONNREFUSED", "TIMEOUT"].map((causeCode) =>
        pingVerdict({ answer: failed({ failure: { causeCode, kind: "unreachable", message: `down ${causeCode}` } }) }),
      ),
    ).toEqual([
      { kind: "retry", message: "down ENOENT" },
      { kind: "retry", message: "down ECONNREFUSED" },
      { kind: "retry", message: "down TIMEOUT" },
    ]);
  });

  it("stops at once on another protocol version or no user id, with the transport's words", () => {
    expect(
      ["PROTOCOL_MISMATCH", "NO_UID"].map((causeCode) =>
        pingVerdict({ answer: failed({ failure: { causeCode, kind: "unreachable", message: `fixed ${causeCode}` } }) }),
      ),
    ).toEqual([
      { kind: "stop", message: "fixed PROTOCOL_MISMATCH" },
      { kind: "stop", message: "fixed NO_UID" },
    ]);
  });

  it("stops at once on a refusal or an answer it cannot read", () => {
    expect([
      pingVerdict({ answer: failed({ failure: { code: "BAD_REQUEST", kind: "refused", message: "refused it" } }) }),
      pingVerdict({ answer: failed({ failure: { kind: "malformed", message: "garbled" } }) }),
    ]).toEqual([
      { kind: "stop", message: "refused it" },
      { kind: "stop", message: "garbled" },
    ]);
  });
});

describe("attributeServing", () => {
  it("keeps a pong from one of the installed app's pids as serving", () => {
    expect(attributeServing({ installedPids: [3, 9], verdict: { appPid: 9, kind: "serving" } })).toEqual({
      appPid: 9,
      kind: "serving",
    });
  });

  it("turns a pong from any other pid into a stop naming it", () => {
    expect(attributeServing({ installedPids: [3], verdict: { appPid: 9, kind: "serving" } })).toEqual({
      kind: "stop",
      message: `the session socket is answered by pid 9, which is not ${INSTALLED_BUNDLE}`,
    });
  });

  it("turns a pong into a stop when no installed copy is running at all", () => {
    expect(attributeServing({ installedPids: [], verdict: { appPid: 9, kind: "serving" } }).kind).toBe("stop");
  });

  it("passes a retry or a stop through unchanged", () => {
    expect([
      attributeServing({ installedPids: [], verdict: { kind: "retry", message: "later" } }),
      attributeServing({ installedPids: [], verdict: { kind: "stop", message: "never" } }),
    ]).toEqual([
      { kind: "retry", message: "later" },
      { kind: "stop", message: "never" },
    ]);
  });
});

describe("renderDesktopOpenOutcome", () => {
  it("says each outcome in one line naming the installed bundle", () => {
    expect([
      renderDesktopOpenOutcome({ outcome: { kind: "not-installed" } }),
      renderDesktopOpenOutcome({ outcome: { appPid: 7, kind: "already-running-serving" } }),
      renderDesktopOpenOutcome({ outcome: { kind: "already-running-not-serving", message: "no socket" } }),
      renderDesktopOpenOutcome({ outcome: { appPid: 8, kind: "launched-serving" } }),
      renderDesktopOpenOutcome({ outcome: { kind: "launched-not-serving", message: "no socket" } }),
      renderDesktopOpenOutcome({ outcome: { kind: "open-failed", message: "open said no" } }),
      renderDesktopOpenOutcome({ outcome: { kind: "inspection-failed", message: "ps said no" } }),
    ]).toEqual([
      `desktop open: ${INSTALLED_BUNDLE} is not installed, so nothing was opened`,
      `desktop open: ${INSTALLED_BUNDLE} is already running and serving sessions (pid 7); it was left alone`,
      `desktop open: ${INSTALLED_BUNDLE} is already running and was left alone, but no socket`,
      `desktop open: opened ${INSTALLED_BUNDLE}; it is serving sessions (pid 8)`,
      `desktop open: opened ${INSTALLED_BUNDLE}, but no socket`,
      `desktop open: could not open ${INSTALLED_BUNDLE} — open said no`,
      "desktop open: could not read which processes are running, so nothing was opened — ps said no",
    ]);
  });
});
