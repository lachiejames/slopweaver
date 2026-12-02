/**
 * Where the strict pin says the chair is hosted: an app pin names the app session and its exact `app:<id>` handle,
 * a cmux pin or no pin leaves cmux deciding, and a pin that will not read says why.
 */
import { describe, expect, it } from "vitest";

import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { chairHostOf } from "../../../talk/chairHost.js";

const APP_ID = "a0000107-0000-4000-8000-0000000000a1";

const APP_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: {
    appSessionId: APP_ID,
    pinnedAtIso: "2026-12-02T00:00:00.000Z",
    session: { host: "claude-code", id: "c-1" },
  },
};

const CMUX_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: {
    pinnedAtIso: "2026-12-02T00:00:00.000Z",
    session: { host: "claude-code", id: "c-1" },
    workspaceId: "ws-chair",
    workspaceRef: "workspace:1",
  },
};

describe("chairHostOf", () => {
  it("names an app chair by its session id and the exact handle the harness resolves", () => {
    expect(chairHostOf({ disposition: APP_PIN })).toEqual({
      appSessionId: APP_ID,
      handle: `app:${APP_ID}`,
      kind: "app",
    });
  });

  it("leaves a cmux pin to cmux", () => {
    expect(chairHostOf({ disposition: CMUX_PIN })).toEqual({ kind: "cmux" });
  });

  it("leaves no pin at all to cmux's live pinned flag", () => {
    expect(chairHostOf({ disposition: { kind: "absent" } })).toEqual({ kind: "cmux" });
  });

  it("says why a mixed or torn pin is not trusted, never reading it as an app chair", () => {
    const disposition: SupervisorPinDisposition = {
      kind: "unreadable",
      named: [],
      why: "the pin names both an app session and a cmux workspace",
    };
    expect(chairHostOf({ disposition })).toEqual({
      kind: "unreadable",
      why: "the pin names both an app session and a cmux workspace",
    });
  });
});
