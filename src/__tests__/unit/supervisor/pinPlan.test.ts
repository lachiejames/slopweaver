/**
 * What a direct `cmux pin` may write, decided from the strict record, the caller's own session and its own location —
 * never from a cmux flag, which is not an input at all.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { type PinLocation, PinPlanErrors, supervisorPinPlan } from "../../../supervisor/pinPlan.js";
import type { VisibleSupervisorSession } from "../../../supervisor/session.js";

const AT = "2026-11-09T01:00:00.000Z";
const CALLER: VisibleSupervisorSession = { host: "claude-code", id: "a0000130-0000-4000-8000-0000000000c1" };
const OTHER: VisibleSupervisorSession = { host: "claude-code", id: "a0000130-0000-4000-8000-0000000000c2" };
const APP_ID = "a0000130-0000-4000-8000-0000000000a1";
const OTHER_APP_ID = "a0000130-0000-4000-8000-0000000000a2";
const HERE_CMUX: PinLocation = { kind: "cmux", workspaceId: "ws-own" };
const HERE_APP: PinLocation = { appSessionId: APP_ID, kind: "app" };

/** A readable cmux record naming `session` in `workspaceId`. */
function cmuxRecord({
  session,
  workspaceId,
}: {
  session: VisibleSupervisorSession;
  workspaceId: string;
}): SupervisorPinDisposition {
  return { kind: "pin", record: { pinnedAtIso: AT, session, workspaceId, workspaceRef: `workspace:${workspaceId}` } };
}

/** A readable app record naming `session` in `appSessionId`. */
function appRecord({
  session,
  appSessionId,
}: {
  session: VisibleSupervisorSession;
  appSessionId: string;
}): SupervisorPinDisposition {
  return { kind: "pin", record: { appSessionId, pinnedAtIso: AT, session } };
}

describe("supervisorPinPlan", () => {
  it("records the caller when nothing is recorded, at either location", () => {
    expect(
      unwrap(supervisorPinPlan({ disposition: { kind: "absent" }, location: HERE_CMUX, session: CALLER })),
    ).toStrictEqual({ kind: "record" });
    expect(
      unwrap(supervisorPinPlan({ disposition: { kind: "absent" }, location: HERE_APP, session: CALLER })),
    ).toStrictEqual({ kind: "record" });
  });

  it("is already-recorded for the caller's own session at its own cmux workspace", () => {
    const disposition = cmuxRecord({ session: CALLER, workspaceId: "ws-own" });
    expect(unwrap(supervisorPinPlan({ disposition, location: HERE_CMUX, session: CALLER }))).toStrictEqual({
      kind: "already-recorded",
    });
  });

  it("is already-recorded for the caller's own session at its own app session", () => {
    const disposition = appRecord({ appSessionId: APP_ID, session: CALLER });
    expect(unwrap(supervisorPinPlan({ disposition, location: HERE_APP, session: CALLER }))).toStrictEqual({
      kind: "already-recorded",
    });
  });

  it("relocates the caller's own session when the record locates it elsewhere, across hosts too", () => {
    expect(
      unwrap(
        supervisorPinPlan({
          disposition: cmuxRecord({ session: CALLER, workspaceId: "ws-chair" }),
          location: HERE_CMUX,
          session: CALLER,
        }),
      ),
    ).toStrictEqual({ kind: "relocate" });
    expect(
      unwrap(
        supervisorPinPlan({
          disposition: cmuxRecord({ session: CALLER, workspaceId: "ws-own" }),
          location: HERE_APP,
          session: CALLER,
        }),
      ),
    ).toStrictEqual({ kind: "relocate" });
  });

  it("is a re-record from the recorded session when another session is recorded at the caller's own workspace", () => {
    const disposition = cmuxRecord({ session: OTHER, workspaceId: "ws-own" });
    expect(unwrap(supervisorPinPlan({ disposition, location: HERE_CMUX, session: CALLER }))).toStrictEqual({
      from: OTHER,
      kind: "re-record",
    });
  });

  it("is a re-record when another session is recorded at the caller's own app session", () => {
    const disposition = appRecord({ appSessionId: APP_ID, session: OTHER });
    expect(unwrap(supervisorPinPlan({ disposition, location: HERE_APP, session: CALLER }))).toStrictEqual({
      from: OTHER,
      kind: "re-record",
    });
  });

  it("reads the same id under another host as another session, so it re-records rather than matching", () => {
    const codexSameId: VisibleSupervisorSession = { host: "codex", id: CALLER.id };
    const disposition = cmuxRecord({ session: codexSameId, workspaceId: "ws-own" });
    expect(unwrap(supervisorPinPlan({ disposition, location: HERE_CMUX, session: CALLER }))).toStrictEqual({
      from: codexSameId,
      kind: "re-record",
    });
  });

  it("refuses a record naming another session in another cmux workspace — that move is a takeover", () => {
    const refused = unwrapErr(
      supervisorPinPlan({
        disposition: cmuxRecord({ session: OTHER, workspaceId: "ws-chair" }),
        location: HERE_CMUX,
        session: CALLER,
      }),
    );
    expect(refused).toStrictEqual(PinPlanErrors.otherRecorded({ label: "workspace:ws-chair", session: OTHER }));
    expect(refused.message).toBe(
      `the supervisor pin record names session ${OTHER.id} at workspace:ws-chair, so recording this session would ` +
        "replace it by precedence — take over with `slopweaver cmux takeover` instead",
    );
  });

  it("refuses a record naming another session at another app session, and a cmux record from an app caller", () => {
    expect(
      unwrapErr(
        supervisorPinPlan({
          disposition: appRecord({ appSessionId: OTHER_APP_ID, session: OTHER }),
          location: HERE_APP,
          session: CALLER,
        }),
      ).code,
    ).toBe("OTHER_PIN_RECORDED");
    expect(
      unwrapErr(
        supervisorPinPlan({
          disposition: cmuxRecord({ session: OTHER, workspaceId: "ws-own" }),
          location: HERE_APP,
          session: CALLER,
        }),
      ).code,
    ).toBe("OTHER_PIN_RECORDED");
  });

  it("refuses an app record naming another session from a cmux caller, whatever the app session id", () => {
    expect(
      unwrapErr(
        supervisorPinPlan({
          disposition: appRecord({ appSessionId: APP_ID, session: OTHER }),
          location: HERE_CMUX,
          session: CALLER,
        }),
      ),
    ).toStrictEqual(PinPlanErrors.otherRecorded({ label: `app:${APP_ID}`, session: OTHER }));
  });

  it("refuses an unreadable record, which could name any session", () => {
    const refused = unwrapErr(
      supervisorPinPlan({
        disposition: { kind: "unreadable", named: [], why: "the supervisor pin does not parse as one record shape" },
        location: HERE_CMUX,
        session: CALLER,
      }),
    );
    expect(refused.code).toBe("PIN_RECORD_UNREADABLE");
    expect(refused.message).toBe(
      "the supervisor pin does not parse as one record shape, and it could name any session, so it is not overwritten",
    );
  });
});
