/**
 * Where the strict pin record says the chair is hosted: an app record names the app session and its exact `app:<id>`
 * handle, a cmux record names the recorded session and the workspace that locates it, no record is nobody, and a
 * record that will not read says why.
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

/** A cmux record's fields, its holder left to each case. */
const CMUX_LOCATION = {
  pinnedAtIso: "2026-12-02T00:00:00.000Z",
  workspaceId: "ws-chair",
  workspaceRef: "workspace:1",
} as const;

const CMUX_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: { ...CMUX_LOCATION, session: { host: "claude-code", id: "c-1" } },
};

describe("chairHostOf", () => {
  it("names an app chair by its session id and the exact handle the harness resolves", () => {
    expect(chairHostOf({ disposition: APP_PIN })).toEqual({
      appSessionId: APP_ID,
      handle: `app:${APP_ID}`,
      kind: "app",
    });
  });

  it("names a cmux chair by the recorded session and the workspace that locates it", () => {
    expect(chairHostOf({ disposition: CMUX_PIN })).toEqual({
      kind: "cmux",
      session: { host: "claude-code", id: "c-1" },
      workspaceId: "ws-chair",
      workspaceRef: "workspace:1",
    });
  });

  it("keeps a Codex holder's host, so a Claude session with the same id is never taken for it", () => {
    const disposition: SupervisorPinDisposition = {
      kind: "pin",
      record: { ...CMUX_LOCATION, session: { host: "codex", id: "c-1" } },
    };
    expect(chairHostOf({ disposition })).toEqual({
      kind: "cmux",
      session: { host: "codex", id: "c-1" },
      workspaceId: "ws-chair",
      workspaceRef: "workspace:1",
    });
  });

  it("is nobody with no record at all, never a route to whatever cmux flags pinned", () => {
    expect(chairHostOf({ disposition: { kind: "absent" } })).toEqual({ kind: "nobody" });
  });

  it("says why a mixed or torn record is not trusted, never reading it as nobody or an app chair", () => {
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
