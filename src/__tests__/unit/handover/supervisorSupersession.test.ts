import { describe, expect, it } from "vitest";

import {
  type ChairRegistryRead,
  firstSeatedInstants,
  recordedChairSlug,
  type SupervisorDocRow,
  supersededSupervisorDocs,
} from "../../../handover/supervisorSupersession.js";
import type { SessionItem } from "../../../sessions/session.js";
import type { SupervisorPinRecord } from "../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";

const CHAIR_ID = "a0000301-0000-4000-8000-0000000000c1";
const OTHER_ID = "a0000301-0000-4000-8000-0000000000c2";
const CHAIR_WORKSPACE_ID = "11111111-2222-4333-8444-555555555555";

/** A cmux pin record naming the chair's Claude session, located in its workspace. */
const CMUX_RECORD: SupervisorPinRecord = {
  pinnedAtIso: "2026-12-04T10:00:00.000Z",
  session: { host: "claude-code", id: CHAIR_ID },
  workspaceId: CHAIR_WORKSPACE_ID,
  workspaceRef: "workspace:7",
};

const pinned = ({ record }: { record: SupervisorPinRecord }): SupervisorPinDisposition => ({ kind: "pin", record });

/** A registry read holding the given rows and no refused file. */
const registry = ({
  rows,
  refused = [],
}: {
  rows: readonly { sessionId: string; cwd: string }[];
  refused?: readonly string[];
}): ChairRegistryRead => ({ kind: "read", refused, sessions: rows });

/** One folded session ledger row. */
const session = (over: Partial<SessionItem> = {}): SessionItem => ({
  lastEventIso: "2026-09-11T06:00:00.000Z",
  sessionKey: "fresh-supervisor-handoff-9235",
  status: "closed",
  ...over,
});

/** One board doc, as the two fields this decision reads. */
const doc = (over: Partial<SupervisorDocRow> = {}): SupervisorDocRow => ({
  role: "supervisor",
  slug: "fresh-supervisor-handoff-9235",
  ...over,
});

describe("recordedChairSlug", () => {
  it("reads the slug off the recorded session's own working directory in the registry", () => {
    const chair = recordedChairSlug({
      disposition: pinned({ record: CMUX_RECORD }),
      registry: registry({
        rows: [
          { cwd: "/w/.claude/worktrees.noindex/some-row", sessionId: OTHER_ID },
          { cwd: "/w/.claude/worktrees.noindex/fresh-supervisor-handoff-9291", sessionId: CHAIR_ID },
        ],
      }),
    });
    expect(chair).toEqual({ kind: "resolved", slug: "fresh-supervisor-handoff-9291" });
  });

  it("names an app-held chair's doc the same way: the record's session, wherever it is hosted", () => {
    const chair = recordedChairSlug({
      disposition: pinned({
        record: {
          appSessionId: "a0000301-0000-4000-8000-0000000000a1",
          pinnedAtIso: "2026-12-04T10:00:00.000Z",
          session: { host: "claude-code", id: CHAIR_ID },
        },
      }),
      registry: registry({
        rows: [{ cwd: "/w/.claude/worktrees.noindex/fresh-supervisor-handoff-9300", sessionId: CHAIR_ID }],
      }),
    });
    expect(chair).toEqual({ kind: "resolved", slug: "fresh-supervisor-handoff-9300" });
  });

  it("is unresolved with NO record, whatever cmux shows: a pinned, titled workspace names nobody", () => {
    const chair = recordedChairSlug({
      disposition: { kind: "absent" },
      registry: registry({
        rows: [{ cwd: "/w/.claude/worktrees.noindex/fresh-supervisor-handoff-9291", sessionId: CHAIR_ID }],
      }),
    });
    expect(chair).toEqual({
      kind: "unresolved",
      why: "no supervisor pin record names a chair, so no chair could be ordered against",
    });
  });

  it("is unresolved, never nobody, for a record that will not read", () => {
    const chair = recordedChairSlug({
      disposition: { kind: "unreadable", named: [], why: "the pin file is not JSON" },
      registry: registry({ rows: [] }),
    });
    expect(chair).toEqual({
      kind: "unresolved",
      why: "the supervisor pin record would not read (the pin file is not JSON), so the current chair is unknown",
    });
  });

  it("does not take a new session in the recorded workspace for the chair: only the recorded session id counts", () => {
    const chair = recordedChairSlug({
      disposition: pinned({ record: CMUX_RECORD }),
      registry: registry({
        rows: [{ cwd: "/w/.claude/worktrees.noindex/fresh-supervisor-handoff-9291", sessionId: OTHER_ID }],
      }),
    });
    expect(chair).toEqual({
      kind: "unresolved",
      why: `the Claude session registry does not name the recorded chair ${CHAIR_ID}, so its doc is unknown`,
    });
  });

  it("is unresolved for a Codex chair, whose working directory is not read here", () => {
    const chair = recordedChairSlug({
      disposition: pinned({ record: { ...CMUX_RECORD, session: { host: "codex", id: CHAIR_ID } } }),
      registry: registry({
        rows: [{ cwd: "/w/.claude/worktrees.noindex/fresh-supervisor-handoff-9291", sessionId: CHAIR_ID }],
      }),
    });
    expect(chair).toEqual({
      kind: "unresolved",
      why: `the recorded chair codex:${CHAIR_ID} is a Codex thread, whose working directory is not read here`,
    });
  });

  it("is unresolved when the registry names the recorded session in two directories", () => {
    const chair = recordedChairSlug({
      disposition: pinned({ record: CMUX_RECORD }),
      registry: registry({
        rows: [
          { cwd: "/w/.claude/worktrees.noindex/fresh-supervisor-handoff-9290", sessionId: CHAIR_ID },
          { cwd: "/w/.claude/worktrees.noindex/fresh-supervisor-handoff-9291", sessionId: CHAIR_ID },
        ],
      }),
    });
    expect(chair).toEqual({
      kind: "unresolved",
      why: `the Claude session registry names the recorded chair ${CHAIR_ID} in 2 directories`,
    });
  });

  it("is unresolved when the recorded session is unlocated and a registry file refused to read", () => {
    const chair = recordedChairSlug({
      disposition: pinned({ record: CMUX_RECORD }),
      registry: registry({ refused: ["4242.json: not JSON"], rows: [] }),
    });
    expect(chair).toEqual({
      kind: "unresolved",
      why: `no readable registry file names the recorded chair ${CHAIR_ID}, and 1 would not read`,
    });
  });

  it("is unresolved when the registry itself would not read", () => {
    const chair = recordedChairSlug({
      disposition: pinned({ record: CMUX_RECORD }),
      registry: { kind: "unread", why: "/h/.claude/sessions could not be read" },
    });
    expect(chair).toEqual({
      kind: "unresolved",
      why: "the Claude session registry could not be read (/h/.claude/sessions could not be read), so the recorded chair's doc is unknown",
    });
  });
});

describe("firstSeatedInstants", () => {
  it("keeps the EARLIEST spawn when one slug was seated twice", () => {
    const seated = firstSeatedInstants({
      sessions: [
        session({ slug: "fresh-supervisor-handoff-9235", spawnedIso: "2026-09-15T12:59:19.040Z" }),
        session({ slug: "fresh-supervisor-handoff-9235", spawnedIso: "2026-09-11T05:50:11.646Z" }),
      ],
    });
    expect(seated.get("fresh-supervisor-handoff-9235")).toBe("2026-09-11T05:50:11.646Z");
  });

  it("omits a session that names no slug", () => {
    const seated = firstSeatedInstants({
      sessions: [session({ sessionKey: "ask-worker-1", spawnedIso: "2026-09-11T05:50:11.646Z" })],
    });
    expect(seated.size).toBe(0);
  });

  it("omits a session registered with no spawn instant", () => {
    const seated = firstSeatedInstants({ sessions: [session({ slug: "some-row" })] });
    expect(seated.size).toBe(0);
  });
});

describe("supersededSupervisorDocs", () => {
  const seatedIso = new Map([
    ["fresh-supervisor-handoff-9235", "2026-09-11T05:50:11.646Z"],
    ["fresh-supervisor-handoff-9290", "2026-09-18T11:46:50.085Z"],
    ["fresh-supervisor-handoff-9291", "2026-09-19T04:03:58.128Z"],
  ]);

  const chair9291 = { kind: "resolved", slug: "fresh-supervisor-handoff-9291" } as const;

  it("supersedes every supervisor doc seated before the recorded chair's", () => {
    const result = supersededSupervisorDocs({
      chair: chair9291,
      docs: [
        doc({ slug: "fresh-supervisor-handoff-9235" }),
        doc({ slug: "fresh-supervisor-handoff-9290" }),
        doc({ slug: "fresh-supervisor-handoff-9291" }),
      ],
      seatedIso,
    });
    expect([...result.superseded].toSorted()).toEqual([
      "fresh-supervisor-handoff-9235",
      "fresh-supervisor-handoff-9290",
    ]);
    expect(result.unresolved).toBeUndefined();
  });

  it("never supersedes the recorded chair's own doc", () => {
    const result = supersededSupervisorDocs({
      chair: chair9291,
      docs: [doc({ slug: "fresh-supervisor-handoff-9291" })],
      seatedIso,
    });
    expect(result.superseded.size).toBe(0);
  });

  it("leaves a supervisor doc that has NEVER been seated runnable — the successor written ahead of a handoff", () => {
    const result = supersededSupervisorDocs({
      chair: chair9291,
      docs: [doc({ slug: "fresh-supervisor-handoff-9292" })],
      seatedIso,
    });
    expect(result.superseded.size).toBe(0);
    expect(result.unresolved).toBeUndefined();
  });

  it("leaves an ordinary row alone even when it was seated before the chair", () => {
    const result = supersededSupervisorDocs({
      chair: chair9291,
      docs: [doc({ role: undefined, slug: "fresh-supervisor-handoff-9235" })],
      seatedIso,
    });
    expect(result.superseded.size).toBe(0);
  });

  it("does not supersede a chair seated AFTER the recorded one — a re-seat is not a retirement", () => {
    const result = supersededSupervisorDocs({
      chair: { kind: "resolved", slug: "fresh-supervisor-handoff-9235" },
      docs: [doc({ slug: "fresh-supervisor-handoff-9290" }), doc({ slug: "fresh-supervisor-handoff-9235" })],
      seatedIso,
    });
    expect(result.superseded.size).toBe(0);
  });

  it("supersedes nothing and carries the reason when the recorded chair could not be named", () => {
    const result = supersededSupervisorDocs({
      chair: {
        kind: "unresolved",
        why: "no supervisor pin record names a chair, so no chair could be ordered against",
      },
      docs: [doc({ slug: "fresh-supervisor-handoff-9235" })],
      seatedIso,
    });
    expect(result.superseded.size).toBe(0);
    expect(result.unresolved).toBe("no supervisor pin record names a chair, so no chair could be ordered against");
  });

  it("names why it could not look when the recorded chair's doc has no recorded seating", () => {
    const result = supersededSupervisorDocs({
      chair: { kind: "resolved", slug: "fresh-supervisor-handoff-9999" },
      docs: [doc({ slug: "fresh-supervisor-handoff-9235" })],
      seatedIso,
    });
    expect(result.superseded.size).toBe(0);
    expect(result.unresolved).toBe(
      "the recorded chair's doc fresh-supervisor-handoff-9999 has no recorded seating, so nothing can be ordered against it",
    );
  });

  it("supersedes nothing on an empty board", () => {
    const result = supersededSupervisorDocs({ chair: chair9291, docs: [], seatedIso });
    expect(result.superseded.size).toBe(0);
    expect(result.unresolved).toBeUndefined();
  });
});
