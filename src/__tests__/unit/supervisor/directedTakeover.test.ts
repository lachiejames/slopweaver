/**
 * The pure decisions behind `cmux takeover --to app:<id>`: which `--to` values name an app session, when the caller
 * is the one pinned cmux chair with no app record beside it, which claim names the successor, and when the successor
 * is a supervisor seat. Plain values in, plain values out.
 */
import { describe, expect, it } from "vitest";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import type { SessionItem } from "../../../sessions/session.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import {
  DirectedTakeoverErrors,
  directedSuccessorClaim,
  directedSuccessorRole,
  directedSuccessorRow,
  directedTakeoverDryRunLine,
  parseDirectedTakeoverTarget,
  resolveDirectedCmuxPredecessor,
} from "../../../supervisor/directedTakeover.js";
import type { SuccessorClaimDisposition } from "../../../supervisor/successorClaimStore.js";

const APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";
const OTHER_APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f61";
const SUCCESSOR = { host: "claude-code", id: "a0000013-0000-4000-8000-000000000014" } as const;
const CALLER_ID = "a0000013-0000-4000-8000-000000000099";
const AT = "2026-12-03T06:00:00.000Z";
const ABSENT: SupervisorPinDisposition = { kind: "absent" };
const CLAIM: SuccessorClaimDisposition = {
  claim: { appSessionId: APP_ID, claimedAtIso: AT, session: SUCCESSOR },
  kind: "claim",
};

/** One workspace row with just the fields these decisions read. */
function workspace(
  over: Partial<CmuxWorkspaceSummary> & { workspaceId: string; workspaceRef: string },
): CmuxWorkspaceSummary {
  return {
    currentDirectory: "/repo",
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned: false,
    selected: false,
    title: undefined,
    windowId: "window:1",
    ...over,
  };
}

/** One ledger row, an open app row for the successor unless said otherwise. */
function row(over: Partial<SessionItem> & { sessionKey: string }): SessionItem {
  return {
    cwd: "/w/next",
    harness: "app",
    lastEventIso: AT,
    sessionId: APP_ID,
    slug: over.sessionKey,
    status: "open",
    ...over,
  };
}

const literalDir = ({ dir }: { dir: string }): string => dir;

describe("parseDirectedTakeoverTarget", () => {
  it("takes app:<id> and answers the bare id", () => {
    expect(unwrap(parseDirectedTakeoverTarget({ text: `app:${APP_ID}` }))).toBe(APP_ID);
  });

  it("refuses a cmux workspace ref", () => {
    const refused = unwrapErr(parseDirectedTakeoverTarget({ text: "workspace:7" }));
    expect(refused).toEqual(DirectedTakeoverErrors.invalidTarget({ text: "workspace:7" }));
  });

  it("refuses an app handle whose id is not a bare session id", () => {
    const refused = unwrapErr(parseDirectedTakeoverTarget({ text: "app:../etc" }));
    expect(refused.code).toBe("INVALID_TARGET");
  });

  it("refuses the bare id with no prefix", () => {
    expect(unwrapErr(parseDirectedTakeoverTarget({ text: APP_ID })).code).toBe("INVALID_TARGET");
  });
});

describe("resolveDirectedCmuxPredecessor", () => {
  const own = workspace({ pinned: true, workspaceId: "own", workspaceRef: "workspace:5" });

  it("answers this workspace when cmux pins exactly it and nothing is recorded", () => {
    const resolved = resolveDirectedCmuxPredecessor({
      callerWorkspaceId: "own",
      disposition: ABSENT,
      workspaces: [own, workspace({ workspaceId: "peer", workspaceRef: "workspace:6" })],
    });
    expect(unwrap(resolved)).toBe(own);
  });

  it("answers this workspace when the record is this chair's own cmux record", () => {
    const resolved = resolveDirectedCmuxPredecessor({
      callerWorkspaceId: "own",
      disposition: {
        kind: "pin",
        record: { pinnedAtIso: AT, session: SUCCESSOR, workspaceId: "own", workspaceRef: "workspace:5" },
      },
      workspaces: [own],
    });
    expect(unwrap(resolved)).toBe(own);
  });

  it("refuses when cmux pins nothing", () => {
    const refused = unwrapErr(
      resolveDirectedCmuxPredecessor({
        callerWorkspaceId: "own",
        disposition: ABSENT,
        workspaces: [workspace({ workspaceId: "own", workspaceRef: "workspace:5" })],
      }),
    );
    expect(refused).toEqual(DirectedTakeoverErrors.callerNotPinned({ why: "cmux pins no workspace" }));
  });

  it("refuses when cmux pins another workspace", () => {
    const refused = unwrapErr(
      resolveDirectedCmuxPredecessor({
        callerWorkspaceId: "own",
        disposition: ABSENT,
        workspaces: [
          workspace({ workspaceId: "own", workspaceRef: "workspace:5" }),
          workspace({ pinned: true, workspaceId: "peer", workspaceRef: "workspace:6" }),
        ],
      }),
    );
    expect(refused).toEqual(
      DirectedTakeoverErrors.callerNotPinned({ why: "cmux pins workspace:6, not this workspace" }),
    );
  });

  it("refuses when cmux pins two, naming both", () => {
    const refused = unwrapErr(
      resolveDirectedCmuxPredecessor({
        callerWorkspaceId: "own",
        disposition: ABSENT,
        workspaces: [own, workspace({ pinned: true, workspaceId: "peer", workspaceRef: "workspace:6" })],
      }),
    );
    expect(refused).toEqual(DirectedTakeoverErrors.callerNotPinned({ why: "cmux pins 2 (workspace:5, workspace:6)" }));
  });

  it("refuses an app record beside this pin as a collision, naming the app session", () => {
    const refused = unwrapErr(
      resolveDirectedCmuxPredecessor({
        callerWorkspaceId: "own",
        disposition: { kind: "pin", record: { appSessionId: OTHER_APP_ID, pinnedAtIso: AT, session: SUCCESSOR } },
        workspaces: [own],
      }),
    );
    expect(refused).toEqual(DirectedTakeoverErrors.collision({ appLabel: `app:${OTHER_APP_ID}` }));
  });

  it("refuses an unreadable pin record rather than reading it as absent", () => {
    const refused = unwrapErr(
      resolveDirectedCmuxPredecessor({
        callerWorkspaceId: "own",
        disposition: { kind: "unreadable", named: [], why: "not JSON" },
        workspaces: [own],
      }),
    );
    expect(refused).toEqual(DirectedTakeoverErrors.pinRecordUnreadable({ why: "not JSON" }));
  });
});

describe("directedSuccessorClaim", () => {
  it("answers the claim recorded for the named app session", () => {
    const claim = directedSuccessorClaim({ appSessionId: APP_ID, callerSessionId: CALLER_ID, disposition: CLAIM });
    expect(unwrap(claim)).toEqual({ appSessionId: APP_ID, claimedAtIso: AT, session: SUCCESSOR });
  });

  it("refuses when no claim is recorded, telling the successor to run takeover itself", () => {
    const refused = unwrapErr(
      directedSuccessorClaim({ appSessionId: APP_ID, callerSessionId: CALLER_ID, disposition: { kind: "absent" } }),
    );
    expect(refused.code).toBe("NO_SUCCESSOR_CLAIM");
    expect(refused.message).toContain("the successor runs `slopweaver cmux takeover` itself first");
  });

  it("refuses an unreadable claim, naming why", () => {
    const refused = unwrapErr(
      directedSuccessorClaim({
        appSessionId: APP_ID,
        callerSessionId: CALLER_ID,
        disposition: { kind: "unreadable", why: "does not parse" },
      }),
    );
    expect(refused).toEqual(DirectedTakeoverErrors.noClaim({ label: `app:${APP_ID}`, why: "does not parse" }));
  });

  it("refuses a claim recorded by another app session", () => {
    const refused = unwrapErr(
      directedSuccessorClaim({ appSessionId: OTHER_APP_ID, callerSessionId: CALLER_ID, disposition: CLAIM }),
    );
    expect(refused).toEqual(
      DirectedTakeoverErrors.noClaim({ label: `app:${OTHER_APP_ID}`, why: `the recorded claim is app:${APP_ID}'s` }),
    );
  });

  it("refuses a claim naming the caller's own session", () => {
    const refused = unwrapErr(
      directedSuccessorClaim({ appSessionId: APP_ID, callerSessionId: SUCCESSOR.id, disposition: CLAIM }),
    );
    expect(refused).toEqual(
      DirectedTakeoverErrors.noClaim({
        label: `app:${APP_ID}`,
        why: "the recorded claim names this session, the caller",
      }),
    );
  });
});

describe("directedSuccessorRow", () => {
  it("answers the one open app row in the directory the app reports, with its slug", () => {
    const next = row({ sessionKey: "chair-next" });
    const found = directedSuccessorRow({
      appSessionId: APP_ID,
      canonicalDir: literalDir,
      directory: "/w/next",
      rows: [next],
    });
    expect(unwrap(found)).toEqual({ row: { ...next, sessionId: APP_ID }, slug: "chair-next" });
  });

  it("refuses when no open row carries the id", () => {
    const refused = unwrapErr(
      directedSuccessorRow({
        appSessionId: APP_ID,
        canonicalDir: literalDir,
        directory: "/w/next",
        rows: [row({ sessionId: OTHER_APP_ID, sessionKey: "other" })],
      }),
    );
    expect(refused.code).toBe("SUCCESSOR_ROW_UNMATCHED");
  });

  it("refuses a row in another directory", () => {
    const refused = unwrapErr(
      directedSuccessorRow({
        appSessionId: APP_ID,
        canonicalDir: literalDir,
        directory: "/w/elsewhere",
        rows: [row({ sessionKey: "next" })],
      }),
    );
    expect(refused.code).toBe("SUCCESSOR_ROW_UNMATCHED");
  });

  it("refuses a row naming no handover slug, since no doc can say it is a supervisor", () => {
    const { slug: _slug, ...unslugged } = row({ sessionKey: "next" });
    const refused = unwrapErr(
      directedSuccessorRow({ appSessionId: APP_ID, canonicalDir: literalDir, directory: "/w/next", rows: [unslugged] }),
    );
    expect(refused).toEqual(
      DirectedTakeoverErrors.notSupervisor({ label: `app:${APP_ID}`, why: "its ledger row names no handover slug" }),
    );
  });
});

describe("directedSuccessorRole", () => {
  const label = `app:${APP_ID}`;

  it("passes a live supervisor doc", () => {
    const passed = directedSuccessorRole({
      appSessionId: APP_ID,
      doc: { archived: false, kind: "doc", role: "supervisor" },
      slug: "next",
    });
    expect(unwrap(passed)).toBeUndefined();
  });

  it("refuses a worker doc, the typed Messenger card's included", () => {
    const refused = unwrapErr(
      directedSuccessorRole({
        appSessionId: APP_ID,
        doc: { archived: false, kind: "doc", role: undefined },
        slug: "next",
      }),
    );
    expect(refused).toEqual(
      DirectedTakeoverErrors.notSupervisor({ label, why: "next's doc does not carry role: supervisor" }),
    );
  });

  it("refuses an archived supervisor doc", () => {
    const refused = unwrapErr(
      directedSuccessorRole({
        appSessionId: APP_ID,
        doc: { archived: true, kind: "doc", role: "supervisor" },
        slug: "next",
      }),
    );
    expect(refused).toEqual(DirectedTakeoverErrors.notSupervisor({ label, why: "next's doc is archived" }));
  });

  it("refuses a slug with no doc", () => {
    const refused = unwrapErr(directedSuccessorRole({ appSessionId: APP_ID, doc: { kind: "none" }, slug: "next" }));
    expect(refused).toEqual(DirectedTakeoverErrors.notSupervisor({ label, why: "no handover doc is named next" }));
  });

  it("refuses a doc that will not read", () => {
    const refused = unwrapErr(
      directedSuccessorRole({
        appSessionId: APP_ID,
        doc: { kind: "unreadable", why: "bad front matter" },
        slug: "next",
      }),
    );
    expect(refused).toEqual(
      DirectedTakeoverErrors.notSupervisor({ label, why: "next's doc would not read: bad front matter" }),
    );
  });
});

describe("directedTakeoverDryRunLine", () => {
  it("names every act in the order the move takes them, the self-close last", () => {
    expect(
      directedTakeoverDryRunLine({ appSessionId: APP_ID, predecessorRef: "workspace:5", predecessorSlug: "chair-9" }),
    ).toBe(
      `cmux takeover: --dry-run — would record app:${APP_ID} as the supervisor, unpin workspace:5, close chair-9's ` +
        "board row and ledger row, then force-close workspace:5 last",
    );
  });
});
