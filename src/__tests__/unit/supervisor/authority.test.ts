/**
 * `decideSupervisor`: the record is the authority, matched on host and session id; a workspace id locates and never
 * identifies, and no cmux flag is an input at all.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { parseSupervisorPin, type SupervisorPinRecord } from "../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import {
  decideSupervisor,
  heldSupervisorSession,
  isSupervisorSession,
  recordedChairWorkspaceId,
} from "../../../supervisor/authority.js";

const CHAIR_ID = "a0000201-0000-4000-8000-0000000000c1";
const OTHER_ID = "a0000201-0000-4000-8000-0000000000c2";
const APP_ID = "a0000201-0000-4000-8000-0000000000a1";

const CMUX_RECORD: SupervisorPinRecord = {
  pinnedAtIso: "2026-12-04T10:00:00.000Z",
  session: { host: "claude-code", id: CHAIR_ID },
  workspaceId: "11111111-2222-4333-8444-555555555555",
  workspaceRef: "workspace:7",
};

const APP_RECORD: SupervisorPinRecord = {
  appSessionId: APP_ID,
  pinnedAtIso: "2026-12-04T10:00:00.000Z",
  session: { host: "codex", id: CHAIR_ID },
};

const pinned = ({ record }: { record: SupervisorPinRecord }): SupervisorPinDisposition => ({ kind: "pin", record });

describe("recordedChairWorkspaceId", () => {
  it("locates a cmux chair, none for no record or an app chair, and refuses an unreadable record with its why", () => {
    const unreadable: SupervisorPinDisposition = { kind: "unreadable", named: [], why: "the pin file is not JSON" };
    expect([
      unwrap(recordedChairWorkspaceId({ disposition: pinned({ record: CMUX_RECORD }) })),
      unwrap(recordedChairWorkspaceId({ disposition: pinned({ record: APP_RECORD }) })),
      unwrap(recordedChairWorkspaceId({ disposition: { kind: "absent" } })),
      unwrapErr(recordedChairWorkspaceId({ disposition: unreadable })),
    ]).toEqual(["11111111-2222-4333-8444-555555555555", undefined, undefined, "the pin file is not JSON"]);
  });
});

describe("decideSupervisor", () => {
  it("names nobody when no record exists, whatever cmux shows", () => {
    expect(
      decideSupervisor({
        candidate: { kind: "session", session: { host: "claude-code", id: CHAIR_ID } },
        disposition: { kind: "absent" },
      }),
    ).toEqual({ kind: "nobody", reason: "no-record" });
  });

  it("is unresolved, never nobody, for a record that will not read, keeping what it named", () => {
    const named = [{ host: "claude-code" as const, id: CHAIR_ID }];
    expect(
      decideSupervisor({
        candidate: { kind: "not-asked" },
        disposition: { kind: "unreadable", named, why: "the pin file is not JSON" },
      }),
    ).toEqual({ kind: "unresolved", named, why: "the pin file is not JSON" });
  });

  it("holds the recorded session and reports the relation as not asked when no candidate is given", () => {
    expect(
      decideSupervisor({ candidate: { kind: "not-asked" }, disposition: pinned({ record: CMUX_RECORD }) }),
    ).toEqual({ kind: "held", record: CMUX_RECORD, relation: "not-asked" });
  });

  it("matches the exact host and session id", () => {
    const authority = decideSupervisor({
      candidate: { kind: "session", session: { host: "claude-code", id: CHAIR_ID } },
      disposition: pinned({ record: CMUX_RECORD }),
    });
    expect(authority).toEqual({ kind: "held", record: CMUX_RECORD, relation: "same-session" });
  });

  it("reads the same id under another host as another session", () => {
    const authority = decideSupervisor({
      candidate: { kind: "session", session: { host: "codex", id: CHAIR_ID } },
      disposition: pinned({ record: CMUX_RECORD }),
    });
    expect(authority).toEqual({ kind: "held", record: CMUX_RECORD, relation: "other-session" });
  });

  it("reads a new session in the recorded workspace as another session: a workspace id never identifies", () => {
    const authority = decideSupervisor({
      candidate: { kind: "session", session: { host: "claude-code", id: OTHER_ID } },
      disposition: pinned({ record: CMUX_RECORD }),
    });
    expect(authority).toEqual({ kind: "held", record: CMUX_RECORD, relation: "other-session" });
  });

  it("never matches a blank session id", () => {
    const authority = decideSupervisor({
      candidate: { kind: "session", session: { host: "claude-code", id: "  " } },
      disposition: pinned({ record: CMUX_RECORD }),
    });
    expect(authority).toEqual({ kind: "held", record: CMUX_RECORD, relation: "other-session" });
  });

  it("decides an app record the same way, by its session and never its app session id", () => {
    expect(
      isSupervisorSession({ disposition: pinned({ record: APP_RECORD }), session: { host: "codex", id: CHAIR_ID } }),
    ).toBe(true);
    expect(
      isSupervisorSession({ disposition: pinned({ record: APP_RECORD }), session: { host: "codex", id: APP_ID } }),
    ).toBe(false);
  });

  it("reads a legacy record carrying only claudeSessionId as that Claude session", () => {
    const legacy = parseSupervisorPin({
      text: JSON.stringify({
        claudeSessionId: CHAIR_ID,
        pinnedAtIso: "2026-12-04T10:00:00.000Z",
        workspaceId: "11111111-2222-4333-8444-555555555555",
        workspaceRef: "workspace:7",
      }),
    })!;
    expect(
      isSupervisorSession({ disposition: pinned({ record: legacy }), session: { host: "claude-code", id: CHAIR_ID } }),
    ).toBe(true);
  });
});

describe("heldSupervisorSession", () => {
  it("is the record's session when held, and undefined for nobody or unresolved", () => {
    expect(
      heldSupervisorSession({
        authority: decideSupervisor({ candidate: { kind: "not-asked" }, disposition: pinned({ record: CMUX_RECORD }) }),
      }),
    ).toEqual({ host: "claude-code", id: CHAIR_ID });
    expect(heldSupervisorSession({ authority: { kind: "nobody", reason: "no-record" } })).toBeUndefined();
    expect(heldSupervisorSession({ authority: { kind: "unresolved", named: [], why: "x" } })).toBeUndefined();
  });
});
