/**
 * What `fleet chair` prints: a down chair carries the outage key the app keys its one automatic attempt on, the
 * pinned chair's identity and never an instant, and nothing else carries a key.
 */
import { describe, expect, it } from "vitest";

import { fleetChairReportOf } from "../../../fleet/fleetChairReport.js";
import { recoveryChairVerdictOf } from "../../../fleet/recoveryChairReading.js";
import type { AppSessionSnapshot } from "../../../sessionHarness/appProtocol.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";

const SESSION = { host: "claude-code", id: "11111111-1111-4111-8111-111111111111" } as const;

const APP_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: { appSessionId: "old-chair", pinnedAtIso: "2026-11-25T08:00:00.000Z", session: SESSION },
};

const CMUX_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: {
    pinnedAtIso: "2026-11-25T08:00:00.000Z",
    session: SESSION,
    workspaceId: "AAAA-BBBB",
    workspaceRef: "workspace:9",
  },
};

/** A session the app lists. */
function listed({
  sessionId,
  ledgerKey,
  state,
}: {
  sessionId: string;
  ledgerKey: string;
  state: AppSessionSnapshot["state"];
}): AppSessionSnapshot {
  return {
    directory: "/repo",
    handle: `app:${sessionId}`,
    ledgerKey,
    openedAtIso: "2026-11-25T08:00:00.000Z",
    sessionId,
    state,
    title: "Supervisor",
    vendor: "claude",
  };
}

describe("fleetChairReportOf", () => {
  it("keys an app chair the app no longer lists on its app session id", () => {
    const verdict = recoveryChairVerdictOf({ cmux: undefined, disposition: APP_PIN, sessions: [] });
    expect(fleetChairReportOf({ verdict })).toEqual({
      kind: "down",
      outageKey: "app:old-chair",
      schemaVersion: 1,
      why: "the desktop app no longer runs the supervisor on app:old-chair",
    });
  });

  it("keys an app chair the app ended on the same id, so an ended and a vanished chair are one outage", () => {
    const sessions = [listed({ ledgerKey: "fresh-supervisor-handoff-9040", sessionId: "old-chair", state: "closed" })];
    const verdict = recoveryChairVerdictOf({ cmux: undefined, disposition: APP_PIN, sessions });
    expect(fleetChairReportOf({ verdict })).toEqual({
      kind: "down",
      outageKey: "app:old-chair",
      schemaVersion: 1,
      why: "the supervisor on app:old-chair was closed",
    });
  });

  it("keys a cmux chair on its stable workspace id, never the display ref", () => {
    const verdict = recoveryChairVerdictOf({ cmux: { kind: "absent" }, disposition: CMUX_PIN, sessions: [] });
    expect(fleetChairReportOf({ verdict })).toEqual({
      kind: "down",
      outageKey: "cmux:AAAA-BBBB",
      schemaVersion: 1,
      why: "cmux no longer lists the supervisor's workspace workspace:9",
    });
  });

  it("keys a fleet with no pin at all as no-pin", () => {
    const verdict = recoveryChairVerdictOf({ cmux: undefined, disposition: { kind: "absent" }, sessions: [] });
    expect(fleetChairReportOf({ verdict })).toEqual({
      kind: "down",
      outageKey: "no-pin",
      schemaVersion: 1,
      why: "no supervisor is pinned",
    });
  });

  it("reads a running app chair as live with no key", () => {
    const sessions = [listed({ ledgerKey: "fresh-supervisor-handoff-9040", sessionId: "old-chair", state: "idle" })];
    const verdict = recoveryChairVerdictOf({ cmux: undefined, disposition: APP_PIN, sessions });
    expect(fleetChairReportOf({ verdict })).toEqual({
      kind: "live",
      schemaVersion: 1,
      why: "the supervisor runs on app:old-chair",
    });
  });

  it("reads a successor already starting beside a down chair as booting with no key", () => {
    const sessions = [listed({ ledgerKey: "fresh-supervisor-handoff-9041", sessionId: "new-chair", state: "running" })];
    const verdict = recoveryChairVerdictOf({ cmux: undefined, disposition: APP_PIN, sessions });
    expect(fleetChairReportOf({ verdict })).toEqual({
      kind: "booting",
      schemaVersion: 1,
      why: "a new supervisor is starting on app:new-chair (fresh-supervisor-handoff-9041)",
    });
  });

  it("reads a Codex holder as unknown with no key, so nothing automatic opens over it", () => {
    const disposition: SupervisorPinDisposition = {
      kind: "pin",
      record: {
        appSessionId: "codex-chair",
        pinnedAtIso: "2026-11-25T08:00:00.000Z",
        session: { host: "codex", id: "22222222-2222-4222-8222-222222222222" },
      },
    };
    const report = fleetChairReportOf({
      verdict: recoveryChairVerdictOf({ cmux: undefined, disposition, sessions: [] }),
    });
    expect(report.kind).toBe("unknown");
    expect(report.why).toContain("names a Codex thread on app:codex-chair");
  });
});
